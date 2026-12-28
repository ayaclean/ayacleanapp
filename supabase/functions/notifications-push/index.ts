// Ayana Clean — Edge Function « notifications-push »
// Envoie les notifications push (Web Push standard, clés VAPID) de l'appli :
//   - nouveau ticket créé
//   - ticket fermé (statut passé à « Résolu »)
//   - agent qui pointe (arrivée / départ)
//
// Comment ça marche :
//   1. L'appli demande la clé publique VAPID (GET ?action=public-key),
//      s'abonne auprès du service push du téléphone (Apple / Google),
//      puis enregistre son abonnement dans la table push_subscriptions.
//   2. Des déclencheurs Postgres (supabase/notifications.sql) appellent cette
//      fonction à chaque insertion / fermeture concernée, avec un secret
//      partagé dans l'en-tête x-notif-secret.
//   3. La fonction envoie la notification chiffrée à chaque appareil abonné
//      et supprime les abonnements expirés (réponses 404 / 410).
//
// Les clés VAPID sont générées par la fonction au premier besoin et rangées
// dans la table push_config, verrouillée (RLS activée, aucune politique :
// seul le rôle service_role, utilisé ici, peut la lire). La clé privée ne
// quitte jamais le serveur, elle n'est ni dans le dépôt ni dans l'appli.
// Aucun service externe, aucun compte à créer, rien de payant : Web Push
// est le standard gratuit des navigateurs (Apple et Google l'acheminent).
//
// Limite honnête (même posture que le reste de l'appli) : l'authentification
// est encore côté navigateur, le rôle anon peut enregistrer / supprimer des
// abonnements. Sans la clé privée VAPID, personne ne peut envoyer de
// notification à ces abonnements ; le pire cas est une suppression
// d'abonnements (il suffit de réactiver dans l'appli). À durcir avec
// Supabase Auth + RLS par rôle avant de vrais clients (voir SECURITY.md).

import { createClient } from "jsr:@supabase/supabase-js@2";
import { buildPushPayload } from "npm:@block65/webcrypto-web-push@2";

const VAPID_SUBJECT = "mailto:contact@ayanaclean.fr";
const APP_URL = "https://ayaclean.github.io/ayacleanapp/";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-notif-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

// __TESTABLE_START__
// Fonctions pures (construction du texte des notifications), testées hors
// ligne avec des exemples simulés. Ne pas ajouter d'annotations de type ici.
function ayanaNotifText(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// event : { type: 'INSERT'|'UPDATE', table: 'tickets'|'checkins',
//           record: {...}, old_record: {...}|null }
// names : { building: 'Tour Horizon'|null, agent: 'Prénom Nom'|null }
// Renvoie { title, body, tag, url } ou null si l'événement ne notifie pas.
function ayanaBuildNotification(event, names) {
  if (!event || !event.record) return null;
  var record = event.record;
  var building = names && names.building ? names.building : "";
  var agent = names && names.agent ? names.agent : "";

  if (event.table === "tickets" && event.type === "INSERT") {
    var title = ayanaNotifText(record.title, 80) || "Incident signalé";
    var parts = [];
    if (building) parts.push(building);
    if (record.floor) parts.push("étage " + ayanaNotifText(record.floor, 20));
    if (record.priority) {
      parts.push("priorité " + ayanaNotifText(record.priority, 20));
    }
    return {
      title: "🆕 Nouveau ticket",
      body: title + (parts.length ? " — " + parts.join(", ") : ""),
      tag: "ticket-" + (record.id || "nouveau"),
      url: APP_URL,
    };
  }

  if (event.table === "tickets" && event.type === "UPDATE") {
    var oldStatus = event.old_record ? event.old_record.status : null;
    if (record.status !== "Résolu" || oldStatus === "Résolu") return null;
    var closedTitle = ayanaNotifText(record.title, 80) || "Ticket";
    return {
      title: "✅ Ticket fermé",
      body: closedTitle + (building ? " — " + building : ""),
      tag: "ticket-" + (record.id || "ferme"),
      url: APP_URL,
    };
  }

  if (event.table === "checkins" && event.type === "INSERT") {
    var type = ayanaNotifText(record.type, 20) || "Pointage";
    var who = agent || "Un agent";
    return {
      title: type === "Arrivée" ? "🕐 Arrivée pointée" : "🕐 Départ pointé",
      body: who + (building ? " — " + building : ""),
      tag: "pointage-" + (record.id || "nouveau"),
      url: APP_URL,
    };
  }

  return null;
}
// __TESTABLE_END__

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function generateVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const rawPublic = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (!jwk.d) throw new Error("Clé privée VAPID illisible.");
  // jwk.d est déjà en base64url (scalaire privé de 32 octets).
  return { publicKey: base64UrlEncode(rawPublic), privateKey: jwk.d };
}

type PushConfig = {
  vapid_public_key: string | null;
  vapid_private_key: string | null;
  webhook_secret: string | null;
};

// Lit la configuration (ligne unique id=1), la crée / complète si besoin.
async function ensureConfig(supabase: ReturnType<typeof createClient>): Promise<PushConfig> {
  const { data, error } = await supabase
    .from("push_config")
    .select("vapid_public_key, vapid_private_key, webhook_secret")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw new Error("Table push_config illisible : " + error.message);

  let config: PushConfig = data ?? {
    vapid_public_key: null,
    vapid_private_key: null,
    webhook_secret: null,
  };

  if (!config.vapid_public_key || !config.vapid_private_key) {
    const keys = await generateVapidKeys();
    config = {
      ...config,
      vapid_public_key: keys.publicKey,
      vapid_private_key: keys.privateKey,
    };
  }
  if (!config.webhook_secret) {
    config = {
      ...config,
      webhook_secret: crypto.randomUUID() + "." + crypto.randomUUID(),
    };
  }

  if (
    !data ||
    data.vapid_public_key !== config.vapid_public_key ||
    data.webhook_secret !== config.webhook_secret
  ) {
    const { error: upsertError } = await supabase
      .from("push_config")
      .upsert({ id: 1, ...config }, { onConflict: "id" });
    if (upsertError) {
      throw new Error("Configuration push non enregistrable : " + upsertError.message);
    }
    // En cas de course entre deux premiers appels, relire la ligne gagnante
    // pour que tout le monde utilise les mêmes clés.
    const { data: reread } = await supabase
      .from("push_config")
      .select("vapid_public_key, vapid_private_key, webhook_secret")
      .eq("id", 1)
      .maybeSingle();
    if (reread?.vapid_public_key && reread?.vapid_private_key) {
      config = reread as PushConfig;
    }
  }
  return config;
}

type SubscriptionRow = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

async function sendToSubscriptions(
  supabase: ReturnType<typeof createClient>,
  config: PushConfig,
  subscriptions: SubscriptionRow[],
  notification: { title: string; body: string; tag: string; url: string },
): Promise<{ sent: number; failed: number; expired: number }> {
  const vapid = {
    subject: VAPID_SUBJECT,
    publicKey: config.vapid_public_key as string,
    privateKey: config.vapid_private_key as string,
  };
  let sent = 0;
  let failed = 0;
  let expired = 0;

  for (const sub of subscriptions) {
    try {
      const payload = await buildPushPayload(
        {
          data: JSON.stringify(notification),
          options: { ttl: 60 * 60 * 12, urgency: "high" },
        },
        {
          endpoint: sub.endpoint,
          expirationTime: null,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        vapid,
      );
      const res = await fetch(sub.endpoint, payload);
      if (res.status === 404 || res.status === 410) {
        // Abonnement expiré (appli désinstallée, autorisation retirée…) :
        // on le retire pour ne plus essayer.
        expired++;
        await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      } else if (res.ok || res.status === 201) {
        sent++;
      } else {
        failed++;
        console.error("Push refusé", res.status, await res.text().catch(() => ""));
      }
    } catch (e) {
      failed++;
      console.error("Push en échec", e);
    }
  }
  return { sent, failed, expired };
}

async function lookupNames(
  supabase: ReturnType<typeof createClient>,
  record: Record<string, unknown>,
): Promise<{ building: string | null; agent: string | null }> {
  let building: string | null = null;
  let agent: string | null = null;
  try {
    if (record.buildingId) {
      const { data } = await supabase
        .from("buildings")
        .select("name")
        .eq("id", record.buildingId as string)
        .maybeSingle();
      building = data?.name ?? null;
    }
    if (record.agentId && record.agentId !== "none") {
      const { data } = await supabase
        .from("agents")
        .select("name")
        .eq("id", record.agentId as string)
        .maybeSingle();
      agent = data?.name ?? null;
    }
  } catch (e) {
    console.error("Noms non retrouvés pour la notification", e);
  }
  return { building, agent };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse(
      { erreur: "Notifications non configurées côté serveur." },
      500,
    );
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  try {
    const config = await ensureConfig(supabase);

    // 1) Appels depuis la base de données (déclencheurs Postgres) :
    //    authentifiés par le secret partagé, jamais par la clé publique.
    const notifSecret = req.headers.get("x-notif-secret");
    if (notifSecret) {
      if (!config.webhook_secret || notifSecret !== config.webhook_secret) {
        return jsonResponse({ erreur: "Accès refusé." }, 401);
      }
      const event = await req.json().catch(() => null);
      if (!event || !event.record) {
        return jsonResponse({ erreur: "Événement illisible." }, 400);
      }
      const names = await lookupNames(supabase, event.record);
      const notification = ayanaBuildNotification(event, names);
      if (!notification) {
        return jsonResponse({ ok: true, ignore: true });
      }
      const { data: subscriptions, error } = await supabase
        .from("push_subscriptions")
        .select("endpoint, p256dh, auth");
      if (error) throw new Error(error.message);
      const result = await sendToSubscriptions(
        supabase,
        config,
        (subscriptions ?? []) as SubscriptionRow[],
        notification,
      );
      return jsonResponse({ ok: true, ...result });
    }

    // 2) Appels depuis l'appli : même garde légère que l'assistant IA
    //    (clé publique publishable, ce n'est pas un secret).
    const apikey = req.headers.get("apikey") ??
      (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!apikey.startsWith("sb_publishable_") && !apikey.startsWith("eyJ")) {
      return jsonResponse({ erreur: "Accès refusé." }, 401);
    }

    const url = new URL(req.url);
    if (req.method === "GET" && url.searchParams.get("action") === "public-key") {
      return jsonResponse({ publicKey: config.vapid_public_key });
    }

    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (body?.action === "test" && typeof body.endpoint === "string") {
        const { data: subscriptions, error } = await supabase
          .from("push_subscriptions")
          .select("endpoint, p256dh, auth")
          .eq("endpoint", body.endpoint);
        if (error) throw new Error(error.message);
        if (!subscriptions || subscriptions.length === 0) {
          return jsonResponse(
            { erreur: "Cet appareil n'est pas encore abonné." },
            404,
          );
        }
        const result = await sendToSubscriptions(
          supabase,
          config,
          subscriptions as SubscriptionRow[],
          {
            title: "🔔 Ayana Clean",
            body: "Les notifications fonctionnent sur cet appareil.",
            tag: "test-notifications",
            url: APP_URL,
          },
        );
        return jsonResponse({ ok: true, ...result });
      }
    }

    return jsonResponse({ erreur: "Demande non reconnue." }, 400);
  } catch (e) {
    console.error(e);
    return jsonResponse(
      {
        erreur:
          "Notifications momentanément indisponibles. " +
          (e instanceof Error ? e.message : ""),
      },
      500,
    );
  }
});
