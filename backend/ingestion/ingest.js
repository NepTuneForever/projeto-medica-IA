
import {
    readdir,
    readFile,
    mkdir,
    writeFile,
    rename
} from "node:fs/promises";

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { embedTexts, EMBEDDING_MODEL } from "../services/embeddings.js";

const BACKEND_DIR = fileURLToPath(new URL("../", import.meta.url));

const DOCUMENTS_DIR = join(BACKEND_DIR, "data", "documents");
const INDEX_PATH = join(
    BACKEND_DIR,
    "data",
    "index",
    "embeddings.json"
);

const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 180;
const BATCH_SIZE = 8;

function splitIntoChunks(text) {
    const normalized = text
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+/g, " ")
        .trim();

    const chunks = [];
    let start = 0;

    while (start < normalized.length) {
        let end = Math.min(start + CHUNK_SIZE, normalized.length);

        if (end < normalized.length) {
            const newline = normalized.lastIndexOf("\n", end);
            const space = normalized.lastIndexOf(" ", end);

            const boundary = Math.max(newline, space);

            if (boundary > start + CHUNK_SIZE * 0.5) {
                end = boundary;
            }
        }

        const chunk = normalized.slice(start, end).trim();

        if (chunk) {
            chunks.push(chunk);
        }

        if (end >= normalized.length) {
            break;
        }

        start = Math.max(end - CHUNK_OVERLAP, start + 1);
    }

    return chunks;
}

async function ingestDocuments() {
    console.log("\nIniciando ingestão de documentos...\n");

    const entries = await readdir(DOCUMENTS_DIR, {
        withFileTypes: true
    });

    const files = entries.filter(entry =>
        entry.isFile() &&
        [".txt", ".md"].includes(
            entry.name.substring(entry.name.lastIndexOf(".")).toLowerCase()
        )
    );

    if (files.length === 0) {
        throw new Error(
            "Nenhum documento TXT ou MD encontrado em data/documents."
        );
    }

    const chunks = [];

    for (const file of files) {
        const filePath = join(DOCUMENTS_DIR, file.name);
        const content = await readFile(filePath, "utf8");

        const documentChunks = splitIntoChunks(content);

        documentChunks.forEach((text, index) => {
            chunks.push({
                id: `${file.name}:${index}`,
                source: file.name,
                chunkIndex: index,
                text
            });
        });

        console.log(
            `${file.name}: ${documentChunks.length} chunks gerados`
        );
    }

    if (chunks.length === 0) {
        throw new Error("Os documentos não possuem conteúdo válido.");
    }

    console.log(`\nGerando embeddings para ${chunks.length} chunks...\n`);

    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        const batch = chunks.slice(i, i + BATCH_SIZE);

        const vectors = await embedTexts(
            batch.map(chunk => chunk.text)
        );

        batch.forEach((chunk, index) => {
            chunk.embedding = vectors[index];
        });

        console.log(
            `Processados: ${Math.min(i + batch.length, chunks.length)}/${chunks.length}`
        );
    }

    const index = {
        version: 1,
        embeddingModel: EMBEDDING_MODEL,
        createdAt: new Date().toISOString(),
        totalChunks: chunks.length,
        chunks
    };

    await mkdir(dirname(INDEX_PATH), {
        recursive: true
    });

    const temporaryPath = `${INDEX_PATH}.tmp`;

    await writeFile(
        temporaryPath,
        JSON.stringify(index, null, 2),
        "utf8"
    );

    await rename(temporaryPath, INDEX_PATH);

    console.log("\nIngestão concluída!");
    console.log(`Total de documentos: ${files.length}`);
    console.log(`Total de chunks: ${chunks.length}`);
    console.log(`Índice salvo em: ${INDEX_PATH}`);
}

ingestDocuments().catch(error => {
    console.error("\nFalha na ingestão:", error.message);
    process.exitCode = 1;
});
