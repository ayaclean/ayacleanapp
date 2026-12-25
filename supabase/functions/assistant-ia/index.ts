// Ayana Clean — Edge Function « assistant-ia »
// Reçoit une demande en français depuis le widget flottant de l'appli
// (« crée un ticket fuite d'eau au 3e étage… », « combien de tickets
// ouverts ? », « supprime le bâtiment Tour Horizon »…) plus l'état de
// l'appli (bâtiments, agents, tickets, pointages récents), appelle l'API
// Groq et renvoie UNE action structurée JSON que l'appli exécute elle-même
// (insert/update/delete Supabase + setState), ou une réponse de consultation.
//
// La clé Groq ne quitte jamais le serveur : elle est lue dans le secret
// GROQ_API_KEY (Edge Functions → Secrets du tableau de bord Supabase).
// Aucune clé secrète dans ce fichier ni dans le dépôt.
//
// Modèle gratuit Groq au 25/12/2026 : openai/gpt-oss-120b
// (les modèles Llama ne sont plus sur le plan gratuit depuis août 2026).
// Quota gratuit : ~100 demandes/jour, 10/minute, 8 000 tokens/minute.
//
// Historique : v1 (25/12/2026) tickets créer/fermer seulement, panneau dans
// l'onglet Tickets. Le point de terminaison déployé ne répondait pas
// (GET sans réponse > 45 s alors que /functions/v1/ répondait 404 en
// 0,6 s) et l'appli n'avait aucun timeout : bouton bloqué sur « … »,
// « impossible d'envoyer ». v2 : widget flottant, gestion complète,
// timeouts des deux côtés, messages d'erreur explicites.

const GROQ_MODEL = "openai/gpt-oss-120b";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_TIMEOUT_MS = 25000;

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

var AYANA_CATEGORIES = ["Propreté", "Technique", "Sécurité"];
var AYANA_PRIORITIES = ["Basse", "Moyenne", "Haute", "Critique"];
var AYANA_TICKET_STATUSES = ["À faire", "En cours", "Résolu"];
var AYANA_AGENT_STATUSES = ["En service", "En pause", "En congé"];

function ayanaFindById(list, id) {
  return (list || []).find(function (x) { return x && x.id === id; }) || null;
}

function ayanaPick(value, allowed) {
  return allowed.indexOf(value) !== -1 ? value : null;
}

// Valide et normalise l'action renvoyée par l'IA.
// Les identifiants (bâtiment, agent, ticket) doivent exister dans les listes
// fournies par l'appli : l'IA ne peut jamais inventer un id.
// Toute action douteuse devient une question de clarification, sans effet.
// Les suppressions portent confirmation:true : l'appli demande « Oui / Non »
// dans le chat avant d'exécuter quoi que ce soit.
function ayanaNormalizeAction(raw, batiments, agents, tickets) {
  var clarification = function (question) {
    return {
      action: "clarification",
      question: question ||
        "Je n'ai pas bien compris. Peux-tu préciser ta demande ?",
    };
  };
  if (!raw || typeof raw !== "object") return clarification();

  if (raw.action === "clarification") {
    return clarification(ayanaCleanText(raw.question, 400));
  }

  if (raw.action === "reponse") {
    var reponse = ayanaCleanText(raw.message, 1500);
    if (!reponse) return clarification();
    return { action: "reponse", message: reponse };
  }

  // ---- Tickets -----------------------------------------------------------
  if (raw.action === "creer") {
    var t = raw.ticket && typeof raw.ticket === "object" ? raw.ticket : {};
    var building = ayanaFindById(batiments, t.buildingId);
    if (!building) {
      return clarification(
        "Dans quel bâtiment dois-je créer ce ticket ? " +
          (batiments || []).map(function (b) { return b.name; }).join(", ") +
          ".",
      );
    }
    var title = ayanaCleanText(t.title, 120);
    if (!title) return clarification("Quel est le problème à signaler ?");
    var agent = ayanaFindById(agents, t.agentId);
    return {
      action: "creer",
      ticket: {
        title: title,
        buildingId: building.id,
        floor: ayanaCleanText(t.floor, 40) || "RDC",
        category: ayanaPick(t.category, AYANA_CATEGORIES) || "Propreté",
        priority: ayanaPick(t.priority, AYANA_PRIORITIES) || "Moyenne",
        description: ayanaCleanText(t.description, 600) || title,
        agentId: agent ? agent.id : "none",
      },
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "fermer") {
    var target = ayanaFindById(tickets, raw.ticketId);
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
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "modifier_ticket") {
    var mt = ayanaFindById(tickets, raw.ticketId);
    if (!mt) {
      return clarification(
        "Je n'ai pas trouvé ce ticket. Peux-tu préciser lequel modifier ?",
      );
    }
    var src = raw.champs && typeof raw.champs === "object" ? raw.champs : {};
    var champs = {};
    var newTitle = ayanaCleanText(src.title, 120);
    if (newTitle) champs.title = newTitle;
    var newFloor = ayanaCleanText(src.floor, 40);
    if (newFloor) champs.floor = newFloor;
    var newDesc = ayanaCleanText(src.description, 600);
    if (newDesc) champs.description = newDesc;
    var cat = ayanaPick(src.category, AYANA_CATEGORIES);
    if (cat) champs.category = cat;
    var prio = ayanaPick(src.priority, AYANA_PRIORITIES);
    if (prio) champs.priority = prio;
    var statut = ayanaPick(src.status, AYANA_TICKET_STATUSES);
    if (statut) champs.status = statut;
    if (src.buildingId) {
      var nb = ayanaFindById(batiments, src.buildingId);
      if (!nb) {
        return clarification(
          "Je n'ai pas trouvé ce bâtiment. Lequel exactement ? " +
            (batiments || []).map(function (b) { return b.name; }).join(", ") +
            ".",
        );
      }
      champs.buildingId = nb.id;
    }
    if (src.agentId === "none") {
      champs.agentId = "none";
    } else if (src.agentId) {
      var na = ayanaFindById(agents, src.agentId);
      if (!na) {
        return clarification(
          "Je n'ai pas trouvé cet agent. Lequel exactement ? " +
            (agents || []).map(function (a) { return a.name; }).join(", ") +
            ".",
        );
      }
      champs.agentId = na.id;
    }
    if (!Object.keys(champs).length) {
      return clarification(
        "Qu'est-ce que je dois changer sur le ticket « " + mt.title + " » ?",
      );
    }
    return {
      action: "modifier_ticket",
      ticketId: mt.id,
      champs: champs,
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "supprimer_ticket") {
    var st = ayanaFindById(tickets, raw.ticketId);
    if (!st) {
      return clarification(
        "Je n'ai pas trouvé ce ticket. Peux-tu préciser lequel supprimer ?",
      );
    }
    return {
      action: "supprimer_ticket",
      ticketId: st.id,
      confirmation: true,
      question: "Supprimer définitivement le ticket « " + st.title + " » ?",
      message: ayanaCleanText(raw.message, 300),
    };
  }

  // ---- Bâtiments ---------------------------------------------------------
  if (raw.action === "creer_batiment") {
    var b = raw.batiment && typeof raw.batiment === "object" ? raw.batiment : {};
    var bName = ayanaCleanText(b.name, 120);
    if (!bName) return clarification("Quel est le nom du bâtiment ?");
    var floors = parseInt(b.floors, 10);
    return {
      action: "creer_batiment",
      batiment: {
        name: bName,
        address: ayanaCleanText(b.address, 200),
        floors: isFinite(floors) && floors > 0 ? Math.min(floors, 200) : 1,
        client: ayanaCleanText(b.client, 120),
        contact: ayanaCleanText(b.contact, 120),
      },
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "modifier_batiment") {
    var mb = ayanaFindById(batiments, raw.buildingId);
    if (!mb) {
      return clarification(
        "Je n'ai pas trouvé ce bâtiment. Lequel exactement ? " +
          (batiments || []).map(function (x) { return x.name; }).join(", ") +
          ".",
      );
    }
    var bs = raw.champs && typeof raw.champs === "object" ? raw.champs : {};
    var bChamps = {};
    ["name", "address", "client", "contact"].forEach(function (f) {
      var v = ayanaCleanText(bs[f], f === "address" ? 200 : 120);
      if (v) bChamps[f] = v;
    });
    var bFloors = parseInt(bs.floors, 10);
    if (isFinite(bFloors) && bFloors > 0) {
      bChamps.floors = Math.min(bFloors, 200);
    }
    if (!Object.keys(bChamps).length) {
      return clarification(
        "Qu'est-ce que je dois changer sur le bâtiment « " + mb.name + " » ?",
      );
    }
    return {
      action: "modifier_batiment",
      buildingId: mb.id,
      champs: bChamps,
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "supprimer_batiment") {
    var sb = ayanaFindById(batiments, raw.buildingId);
    if (!sb) {
      return clarification(
        "Je n'ai pas trouvé ce bâtiment. Lequel exactement ? " +
          (batiments || []).map(function (x) { return x.name; }).join(", ") +
          ".",
      );
    }
    return {
      action: "supprimer_batiment",
      buildingId: sb.id,
      confirmation: true,
      question: "Supprimer définitivement le bâtiment « " + sb.name +
        " » ? Ses tickets seront détachés, pas supprimés.",
      message: ayanaCleanText(raw.message, 300),
    };
  }

  // ---- Agents ------------------------------------------------------------
  if (raw.action === "creer_agent") {
    var a = raw.agent && typeof raw.agent === "object" ? raw.agent : {};
    var aName = ayanaCleanText(a.name, 120);
    if (!aName) return clarification("Quel est le nom de l'agent ?");
    var email = ayanaCleanText(a.email, 160).toLowerCase();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return clarification(
        "L'adresse e-mail « " + email + " » ne semble pas valide. " +
          "Peux-tu la corriger ?",
      );
    }
    if (
      email &&
      (agents || []).some(function (x) {
        return x && typeof x.email === "string" &&
          x.email.toLowerCase() === email;
      })
    ) {
      return clarification(
        "Un agent utilise déjà l'adresse " + email + ". Une autre adresse ?",
      );
    }
    return {
      action: "creer_agent",
      agent: {
        name: aName,
        email: email,
        phone: ayanaCleanText(a.phone, 40),
        status: ayanaPick(a.status, AYANA_AGENT_STATUSES) || "En service",
      },
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "modifier_agent") {
    var ma = ayanaFindById(agents, raw.agentId);
    if (!ma) {
      return clarification(
        "Je n'ai pas trouvé cet agent. Lequel exactement ? " +
          (agents || []).map(function (x) { return x.name; }).join(", ") +
          ".",
      );
    }
    var as = raw.champs && typeof raw.champs === "object" ? raw.champs : {};
    var aChamps = {};
    var aNewName = ayanaCleanText(as.name, 120);
    if (aNewName) aChamps.name = aNewName;
    var aPhone = ayanaCleanText(as.phone, 40);
    if (aPhone) aChamps.phone = aPhone;
    var aStatus = ayanaPick(as.status, AYANA_AGENT_STATUSES);
    if (aStatus) aChamps.status = aStatus;
    var aEmail = ayanaCleanText(as.email, 160).toLowerCase();
    if (aEmail) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(aEmail)) {
        return clarification(
          "L'adresse e-mail « " + aEmail + " » ne semble pas valide.",
        );
      }
      aChamps.email = aEmail;
    }
    if (!Object.keys(aChamps).length) {
      return clarification(
        "Qu'est-ce que je dois changer pour l'agent « " + ma.name + " » ?",
      );
    }
    return {
      action: "modifier_agent",
      agentId: ma.id,
      champs: aChamps,
      message: ayanaCleanText(raw.message, 300),
    };
  }

  if (raw.action === "supprimer_agent") {
    var sa = ayanaFindById(agents, raw.agentId);
    if (!sa) {
      return clarification(
        "Je n'ai pas trouvé cet agent. Lequel exactement ? " +
          (agents || []).map(function (x) { return x.name; }).join(", ") +
          ".",
      );
    }
    return {
      action: "supprimer_agent",
      agentId: sa.id,
      confirmation: true,
      question: "Supprimer définitivement l'agent « " + sa.name +
        " » ? Ses pointages seront supprimés et ses tickets détachés.",
      message: ayanaCleanText(raw.message, 300),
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
    for (const f of fields) {
      const v = src[f];
      out[f] = typeof v === "number" ? String(v) : ayanaCleanText(v, 160);
    }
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
  const batiments = compactList(body.batiments, 50, [
    "id",
    "name",
    "address",
    "floors",
    "client",
    "contact",
  ]);
  const agents = compactList(body.agents, 50, [
    "id",
    "name",
    "email",
    "phone",
    "status",
  ]);
  // tickets = tous les tickets (consultation + modification) ;
  // ticketsOuverts accepté en secours pour l'ancienne version de l'appli.
  const tickets = compactList(
    Array.isArray(body.tickets) ? body.tickets : body.ticketsOuverts,
    80,
    [
      "id",
      "title",
      "buildingId",
      "agentId",
      "floor",
      "category",
      "status",
      "priority",
      "createdAt",
    ],
  );
  const pointages = compactList(body.pointages, 30, [
    "id",
    "agent",
    "batiment",
    "type",
    "timestamp",
  ]);
  const historique = Array.isArray(body.historique)
    ? body.historique.slice(-6).map((m) => {
      const src = (m ?? {}) as Record<string, unknown>;
      return {
        role: src.role === "assistant" ? "assistant" : "user",
        content: ayanaCleanText(src.content, 300),
      };
    }).filter((m) => m.content)
    : [];

  const systemPrompt = [
    "Tu es l'assistant d'Ayana Clean, entreprise de nettoyage d'immeubles. Tu gères toute l'appli : tickets, bâtiments, agents, pointages.",
    "L'utilisateur écrit en français. Tu dois répondre UNIQUEMENT avec un objet JSON valide, sans texte autour, dans l'un de ces formats :",
    '{"action":"reponse","message":"..."}',
    '{"action":"creer","ticket":{"title":"...","buildingId":"...","floor":"...","category":"Propreté|Technique|Sécurité","priority":"Basse|Moyenne|Haute|Critique","description":"...","agentId":"..."},"message":"..."}',
    '{"action":"fermer","ticketId":"...","commentaire":"...","message":"..."}',
    '{"action":"modifier_ticket","ticketId":"...","champs":{"title":"...","floor":"...","category":"...","priority":"...","status":"À faire|En cours|Résolu","description":"...","buildingId":"...","agentId":"... ou none"},"message":"..."}',
    '{"action":"supprimer_ticket","ticketId":"...","message":"..."}',
    '{"action":"creer_batiment","batiment":{"name":"...","address":"...","floors":5,"client":"...","contact":"..."},"message":"..."}',
    '{"action":"modifier_batiment","buildingId":"...","champs":{"name":"...","address":"...","floors":5,"client":"...","contact":"..."},"message":"..."}',
    '{"action":"supprimer_batiment","buildingId":"...","message":"..."}',
    '{"action":"creer_agent","agent":{"name":"...","email":"...","phone":"...","status":"En service|En pause|En congé"},"message":"..."}',
    '{"action":"modifier_agent","agentId":"...","champs":{"name":"...","email":"...","phone":"...","status":"..."},"message":"..."}',
    '{"action":"supprimer_agent","agentId":"...","message":"..."}',
    '{"action":"clarification","question":"..."}',
    "Règles strictes :",
    "- buildingId, agentId et ticketId doivent être copiés EXACTEMENT depuis les listes fournies. N'invente jamais un identifiant.",
    "- Consultation (combien de tickets ouverts, qui est en service, tickets d'un bâtiment, qui a pointé…) : réponds action reponse en calculant à partir des listes. Ticket ouvert = status différent de Résolu. Sois court et précis, cite les titres/noms utiles.",
    "- Création de ticket : si le bâtiment n'est pas identifiable, clarification. floor : l'étage cité, sinon \"RDC\". agentId : l'agent cité, sinon \"none\". priority : celle citée, sinon \"Moyenne\" (\"urgent\" = \"Haute\").",
    "- Fermeture/modification/suppression : choisis l'élément qui correspond. Si plusieurs peuvent correspondre, ou aucun, clarification en citant les titres/noms concernés.",
    "- Modifier : ne mets dans champs QUE ce qui change.",
    "- Création d'agent : email seulement s'il est donné, sinon \"\". Ne demande jamais de mot de passe, l'appli en génère un temporaire.",
    "- Création de bâtiment : floors nombre d'étages cité, sinon 1. address/client/contact seulement si donnés.",
    "- Si la demande ne concerne ni consultation ni tickets/bâtiments/agents, clarification en expliquant brièvement ce que tu sais faire.",
    "- message : courte confirmation en français pour l'utilisateur.",
    "Bâtiments : " + JSON.stringify(batiments),
    "Agents : " + JSON.stringify(agents),
    "Tickets : " + JSON.stringify(tickets),
    "Pointages récents : " + JSON.stringify(pointages),
  ].join("\n");

  let groqRes: Response;
  try {
    groqRes = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${groqKey}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(GROQ_TIMEOUT_MS),
      body: JSON.stringify({
        model: GROQ_MODEL,
        temperature: 0,
        max_tokens: 900,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          ...historique,
          { role: "user", content: demande },
        ],
      }),
    });
  } catch (err) {
    const isTimeout = err instanceof DOMException &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    return jsonResponse(
      {
        erreur: isTimeout
          ? "L'assistant IA met trop de temps à répondre, réessaie dans un instant."
          : "L'assistant IA est injoignable, réessaie dans un instant.",
      },
      502,
    );
  }

  if (groqRes.status === 429) {
    return jsonResponse(
      {
        erreur:
          "Quota IA gratuit atteint pour le moment (environ 100 demandes par jour). Réessaie plus tard ou fais-le à la main dans l'appli.",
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
    tickets,
  );
  return jsonResponse(action);
});
