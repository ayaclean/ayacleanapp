// Ayana Clean — Edge Function « assistant-ia »
// Reçoit une demande en français (« crée un ticket fuite d'eau au 3e étage… »,
// « ferme le ticket fuite d'eau, c'est réparé ») plus les listes de bâtiments,
// d'agents et de tickets ouverts, appelle l'API Groq et renvoie UNE action
// structurée JSON que l'appli exécute elle-même (insert/update Supabase).
//
// La clé Groq ne quitte jamais le serveur : elle est lue dans le secret
// GROQ_API_KEY (Edge Functions → Secrets du tableau de bord Supabase).
// Aucune clé secrète dans ce fichier ni dans le dépôt.
//
// Modèle gratuit Groq au 25/12/2026 : openai/gpt-oss-120b
// (les modèles Llama ne sont plus sur le plan gratuit depuis août 2026).
// Quota gratuit : ~100 demandes/jour, 10/minute, 8 000 tokens/minute.

const GROQ_MODEL = "openai/gpt-oss-120b";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

// __TESTABLE_START__
// Fonctions pures (parsing + validation de la réponse IA), testées hors ligne
// avec des exemples simulés. Ne pas ajouter d'annotations de type ici.
function ayanaCleanText(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function ayanaParseAiJson(content) {
  if (typeof content !== "string") return null;
  var text = content.trim();
  // Retire un éventuel bloc ```json … ```
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(text);
  } catch (e) {
    // Dernier recours : premier objet { … } trouvé dans le texte.
    var start = text.indexOf("{");
    var end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch (e2) {
        return null;
      }
    }
    return null;
  }
}

// Valide et normalise l'action renvoyée par l'IA.
// Les identifiants (bâtiment, agent, ticket) doivent exister dans les listes
// fournies par l'appli : l'IA ne peut jamais inventer un id.
// Toute action douteuse devient une question de clarification, sans effet.
function ayanaNormalizeAction(raw, batiments, agents, ticketsOuverts) {
  var clarification = function (question) {
    return {
      action: "clarification",
      question: question ||
        "Je n'ai pas bien compris. Peux-tu préciser ta demande ?",
    };
  };
  if (!raw || typeof raw !== "object") return clarification();

  if (raw.action === "clarification") {
    return clarification(ayanaCleanText(raw.question, 300));
  }

  if (raw.action === "creer") {
    var t = raw.ticket && typeof raw.ticket === "object" ? raw.ticket : {};
    var building = (batiments || []).find(function (b) {
      return b && b.id === t.buildingId;
    });
    if (!building) {
      return clarification(
        "Dans quel bâtiment dois-je créer ce ticket ? " +
          (batiments || []).map(function (b) { return b.name; }).join(", ") +
          ".",
      );
    }
    var title = ayanaCleanText(t.title, 120);
    if (!title) return clarification("Quel est le problème à signaler ?");
    var agent = (agents || []).find(function (a) {
      return a && a.id === t.agentId;
    });
    var categories = ["Propreté", "Technique", "Sécurité"];
    var priorities = ["Basse", "Moyenne", "Haute", "Critique"];
    return {
      action: "creer",
      ticket: {
        title: title,
        buildingId: building.id,
        floor: ayanaCleanText(t.floor, 40) || "RDC",
        category: categories.indexOf(t.category) !== -1
          ? t.category
          : "Propreté",
        priority: priorities.indexOf(t.priority) !== -1
          ? t.priority
          : "Moyenne",
        description: ayanaCleanText(t.description, 600) || title,
        agentId: agent ? agent.id : "none",
      },
      message: ayanaCleanText(raw.message, 200),
    };
  }

  if (raw.action === "fermer") {
    var target = (ticketsOuverts || []).find(function (tk) {
      return tk && tk.id === raw.ticketId;
    });
    if (!target) {
      return clarification(
        "Je n'ai pas trouvé ce ticket parmi les tickets ouverts. " +
          "Peux-tu préciser lequel fermer ?",
      );
    }
    return {
      action: "fermer",
      ticketId: target.id,
      commentaire: ayanaCleanText(raw.commentaire, 300),
      message: ayanaCleanText(raw.message, 200),
    };
  }

  return clarification();
}
// __TESTABLE_END__

function compactList(list: unknown, max: number, fields: string[]) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, max).map((item) => {
    const out: Record<string, string> = {};
    const src = (item ?? {}) as Record<string, unknown>;
    for (const f of fields) out[f] = ayanaCleanText(src[f], 120);
    return out;
  }).filter((item) => item.id);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ erreur: "Méthode non autorisée." }, 405);
  }

  // Garde légère : l'appli envoie sa clé publique Supabase (publishable).
  // Ce n'est pas un secret, mais cela écarte les appels anonymes directs.
  const apikey = req.headers.get("apikey") ??
    (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!apikey.startsWith("sb_publishable_") && !apikey.startsWith("eyJ")) {
    return jsonResponse({ erreur: "Accès refusé." }, 401);
  }

  const groqKey = Deno.env.get("GROQ_API_KEY");
  if (!groqKey) {
    return jsonResponse(
      { erreur: "Assistant IA non configuré : secret GROQ_API_KEY manquant." },
      500,
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ erreur: "Demande illisible." }, 400);
  }

  const demande = ayanaCleanText(body.demande, 500);
  if (!demande) {
    return jsonResponse({ erreur: "Écris ta demande d'abord." }, 400);
  }
  const batiments = compactList(body.batiments, 100, ["id", "name"]);
  const agents = compactList(body.agents, 100, ["id", "name"]);
  const ticketsOuverts = compactList(body.ticketsOuverts, 50, [
    "id",
    "title",
    "buildingId",
    "status",
    "priority",
  ]);

  const systemPrompt = [
    "Tu es l'assistant tickets d'Ayana Clean, entreprise de nettoyage d'immeubles.",
    "L'utilisateur écrit en français. Tu dois répondre UNIQUEMENT avec un objet JSON valide, sans texte autour, dans l'un de ces trois formats :",
    '{"action":"creer","ticket":{"title":"...","buildingId":"...","floor":"...","category":"Propreté|Technique|Sécurité","priority":"Basse|Moyenne|Haute|Critique","description":"...","agentId":"..."},"message":"..."}',
    '{"action":"fermer","ticketId":"...","commentaire":"...","message":"..."}',
    '{"action":"clarification","question":"..."}',
    "Règles strictes :",
    "- buildingId, agentId et ticketId doivent être copiés EXACTEMENT depuis les listes fournies. N'invente jamais un identifiant.",
    "- Création : si le bâtiment n'est pas identifiable dans la liste, réponds clarification en demandant lequel. floor : l'étage cité, sinon \"RDC\". agentId : l'agent cité, sinon \"none\". priority : celle citée, sinon \"Moyenne\" (\"urgent\" = \"Haute\"). title court et clair, description reprend la demande.",
    "- Fermeture : choisis le ticket ouvert qui correspond. Si plusieurs tickets peuvent correspondre, ou aucun, réponds clarification en citant les titres concernés. commentaire : la raison donnée par l'utilisateur (ex. \"C'est réparé\").",
    "- Si la demande ne concerne ni une création ni une fermeture de ticket, réponds clarification en expliquant brièvement ce que tu sais faire.",
    "- message : courte confirmation en français pour l'utilisateur.",
    "Bâtiments : " + JSON.stringify(batiments),
    "Agents : " + JSON.stringify(agents),
    "Tickets ouverts : " + JSON.stringify(ticketsOuverts),
  ].join("\n");

  let groqRes: Response;
  try {
    groqRes = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        temperature: 0,
        max_tokens: 700,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: demande },
        ],
      }),
    });
  } catch {
    return jsonResponse(
      { erreur: "L'assistant IA est injoignable, réessaie dans un instant." },
      502,
    );
  }

  if (groqRes.status === 429) {
    return jsonResponse(
      {
        erreur:
          "Quota IA gratuit atteint pour le moment (environ 100 demandes par jour). Réessaie plus tard ou crée le ticket à la main.",
      },
      429,
    );
  }
  if (!groqRes.ok) {
    console.error("Erreur Groq :", groqRes.status, await groqRes.text());
    return jsonResponse(
      { erreur: "L'assistant IA a renvoyé une erreur, réessaie." },
      502,
    );
  }

  const data = await groqRes.json().catch(() => null);
  const content = data?.choices?.[0]?.message?.content;
  const action = ayanaNormalizeAction(
    ayanaParseAiJson(content),
    batiments,
    agents,
    ticketsOuverts,
  );
  return jsonResponse(action);
});
