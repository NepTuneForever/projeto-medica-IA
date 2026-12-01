
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";

import { chatWithCuida } from "./services/ollama.js";
import { classifyQuestion } from "./services/classifier.js";
import { retrieveRelevantContext } from "./services/rag.js";

const PORT = 3000;

const PROJECT_ROOT = fileURLToPath(
    new URL("../", import.meta.url)
);

const FRONTEND_DIR = join(PROJECT_ROOT, "frontend");

const STATIC_FILES = new Map([
    ["/", "index.html"],
    ["/index.html", "index.html"],
    ["/style.css", "style.css"],
    ["/script.js", "script.js"]
]);

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8"
};

const GREETINGS = new Set([
    "oi",
    "ola",
    "bom dia",
    "boa tarde",
    "boa noite",
    "oi tudo bem",
    "ola tudo bem",
    "e ai",
    "tudo bem",
    "como vai",
    "obrigado",
    "obrigada",
    "valeu"
]);

const IDENTITY_QUESTIONS = new Set([
    "quem e voce",
    "qual e seu nome",
    "o que voce faz",
    "qual sua funcao"
]);

const REFUSAL_MESSAGE =
    "Sou especializada em orientações sobre marcapasso cardíaco. Não consigo ajudar com esse outro assunto, mas posso esclarecer suas dúvidas sobre o dispositivo.";

const KNOWLEDGE_NOT_FOUND_MESSAGE =
    "Não encontrei informações aprovadas suficientes para responder sua dúvida com segurança. Recomendo confirmar essa questão com a equipe médica responsável pelo seu acompanhamento.";

const API_KEY = process.env.CUIDA_API_KEY;

function isCloudflareRequest(req) {
    return typeof req.headers["cf-connecting-ip"] === "string";
}

function isAuthorized(req) {
    const authorization = req.headers.authorization;

    if (!API_KEY || typeof authorization !== "string") {
        return false;
    }

    const [scheme, token] = authorization.split(" ", 2);

    if (scheme !== "Bearer" || !token) {
        return false;
    }

    const supplied = Buffer.from(token, "utf8");
    const expected = Buffer.from(API_KEY, "utf8");

    return (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
    );
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8"
    });

    res.end(JSON.stringify(data));
}

function normalizeMessage(message) {
    return message
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

async function readRequestBody(req, maxSize = 10000) {
    let body = "";

    for await (const chunk of req) {
        body += chunk;

        if (Buffer.byteLength(body) > maxSize) {
            throw new Error("REQUEST_TOO_LARGE");
        }
    }

    try {
        return JSON.parse(body);
    } catch {
        throw new Error("INVALID_JSON");
    }
}

async function handleChat(req, res) {
    try {
        const payload = await readRequestBody(req);
        const message = payload.message;

        if (
            typeof message !== "string" ||
            !message.trim() ||
            message.length > 2000
        ) {
            return sendJson(res, 400, {
                error: "Informe uma mensagem válida."
            });
        }

        const normalizedMessage = normalizeMessage(message);

        if (GREETINGS.has(normalizedMessage)) {
            return sendJson(res, 200, {
                status: "greeting",
                reply: "Olá! Eu sou a Cuida. Estou aqui para ajudar você com suas dúvidas sobre marcapasso cardíaco. Como posso ajudar?",
                sources: []
            });
        }

        if (IDENTITY_QUESTIONS.has(normalizedMessage)) {
            return sendJson(res, 200, {
                status: "identity",
                reply: "Eu sou a Cuida, sua assistente virtual especializada em marcapasso cardíaco. Posso ajudar você a entender melhor o dispositivo e os cuidados relacionados.",
                sources: []
            });
        }

        const classification = await classifyQuestion(message);
        console.log(`[CLASSIFIER] ${classification.category}: ${message}`);

        const category = classification?.category;

        if (category === "OUT_OF_SCOPE") {
            return sendJson(res, 200, {
                status: "blocked",
                category,
                reply: REFUSAL_MESSAGE,
                sources: []
            });
        }

        if (category === "URGENT") {
            return sendJson(res, 200, {
                status: "urgent",
                category,
                reply: "Os sintomas que você descreveu podem exigir atendimento imediato. Ligue para o SAMU, pelo número 192, ou procure um serviço de emergência agora. Não espere pela resposta desta assistente.",
                sources: []
            });
        }

        if (category !== "IN_SCOPE") {
            return sendJson(res, 200, {
                status: "clarification",
                category: "UNCLEAR",
                reply: "Não consegui identificar sua dúvida com segurança. Você poderia explicar um pouco melhor?",
                sources: []
            });
        }

        const retrieval = await retrieveRelevantContext(message);

        if (!retrieval.found) {
            return sendJson(res, 200, {
                status: "knowledge_not_found",
                category,
                reply: KNOWLEDGE_NOT_FOUND_MESSAGE,
                sources: []
            });
        }

        const reply = await chatWithCuida(
            message,
            retrieval.context
        );

        return sendJson(res, 200, {
            status: "answered",
            category,
            reply,
            sources: retrieval.sources.map(source => ({
                title: source
            }))
        });

    } catch (error) {
        if (error.message === "REQUEST_TOO_LARGE") {
            return sendJson(res, 413, {
                error: "Requisição muito grande."
            });
        }

        if (error.message === "INVALID_JSON") {
            return sendJson(res, 400, {
                error: "JSON inválido."
            });
        }

        console.error("Erro na rota /api/chat:", error);

        return sendJson(res, 503, {
            status: "error",
            reply: "Não consegui processar sua pergunta no momento. Tente novamente em instantes."
        });
    }
}

async function handleStaticFile(pathname, res) {
    const filename = STATIC_FILES.get(pathname);

    if (!filename) {
        return false;
    }

    try {
        const filePath = join(FRONTEND_DIR, filename);
        const content = await readFile(filePath);

        const contentType =
            MIME_TYPES[extname(filename)] ||
            "application/octet-stream";

        res.writeHead(200, {
            "Content-Type": contentType
        });

        res.end(content);

    } catch (error) {
        console.error("Erro ao servir frontend:", error);

        sendJson(res, 500, {
            error: "Não foi possível carregar a interface."
        });
    }

    return true;
}

const server = createServer(async (req, res) => {
    const pathname = new URL(
        req.url,
        "http://localhost"
    ).pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
    }

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
    }

    if (req.method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, {
            status: "online",
            service: "Cuida API"
        });
    }

    if (req.method === "POST" && pathname === "/api/chat") {
        if (isCloudflareRequest(req)) {
            if (!API_KEY) {
                return sendJson(res, 503, {
                    error: "Autenticação do backend não configurada."
                });
            }

            if (!isAuthorized(req)) {
                return sendJson(res, 401, {
                    error: "Não autorizado."
                });
            }
        }

        return handleChat(req, res);
    }

    if (req.method === "GET" && pathname === "/favicon.ico") {
        res.writeHead(204);
        return res.end();
    }

    if (req.method === "GET") {
        const served = await handleStaticFile(pathname, res);

        if (served) {
            return;
        }
    }

    return sendJson(res, 404, {
        error: "Rota não encontrada."
    });
});

server.on("error", error => {
    console.error("Erro no servidor:", error);

    if (error.code === "EADDRINUSE") {
        console.error(`A porta ${PORT} já está em uso.`);
    }
});

server.listen(PORT, "127.0.0.1", () => {
    console.log(`Cuida API rodando em http://localhost:${PORT}`);
});
