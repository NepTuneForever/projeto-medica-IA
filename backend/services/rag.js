
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import {
    embedTexts,
    EMBEDDING_MODEL
} from "./embeddings.js";

const INDEX_PATH = fileURLToPath(
    new URL("../data/index/embeddings.json", import.meta.url)
);

const MIN_SIMILARITY = 0.52;

const TOP_K = 4;

function cosineSimilarity(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
        return -1;
    }

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
        dotProduct += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }

    if (normA === 0 || normB === 0) {
        return -1;
    }

    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function loadIndex() {
    try {
        const content = await readFile(INDEX_PATH, "utf8");
        const index = JSON.parse(content);

        if (index.embeddingModel !== EMBEDDING_MODEL) {
            throw new Error(
                "Modelo de embeddings diferente do modelo do índice. Refaça a ingestão."
            );
        }

        if (!Array.isArray(index.chunks)) {
            throw new Error("Índice de embeddings inválido.");
        }

        return index;

    } catch (error) {
        if (error.code === "ENOENT") {
            return null;
        }

        throw error;
    }
}

export async function retrieveRelevantContext(question) {
    const index = await loadIndex();

    if (!index || index.chunks.length === 0) {
        return {
            found: false,
            reason: "EMPTY_INDEX",
            chunks: [],
            sources: []
        };
    }

    const [questionEmbedding] = await embedTexts(question);

    const rankedChunks = index.chunks
        .map(chunk => ({
            ...chunk,
            score: cosineSimilarity(
                questionEmbedding,
                chunk.embedding
            )
        }))
        .filter(chunk =>
            Number.isFinite(chunk.score) &&
            chunk.score >= MIN_SIMILARITY
        )
        .sort((a, b) => b.score - a.score)
        .slice(0, TOP_K);

    if (rankedChunks.length === 0) {
        return {
            found: false,
            reason: "LOW_RELEVANCE",
            chunks: [],
            sources: []
        };
    }

    const context = rankedChunks
        .map((chunk, index) => {
            return `
FONTE ${index + 1}: ${chunk.source}

TRECHO:
${chunk.text}
            `.trim();
        })
        .join("\n\n--------------------\n\n");

    const sources = [
        ...new Set(rankedChunks.map(chunk => chunk.source))
    ];

    return {
        found: true,
        context,
        chunks: rankedChunks.map(chunk => ({
            source: chunk.source,
            score: Number(chunk.score.toFixed(4)),
            chunkIndex: chunk.chunkIndex
        })),
        sources
    };
}
