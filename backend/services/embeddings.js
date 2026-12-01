const OLLAMA_URL = "http://127.0.0.1:11434";

export const EMBEDDING_MODEL = "bge-m3";

export async function embedTexts(texts) {
    const inputs = Array.isArray(texts) ? texts : [texts];

    if (
        inputs.length === 0 ||
        inputs.some(text => typeof text !== "string" || !text.trim())
    ) {
        throw new Error("Textos inválidos para embeddings.");
    }

    const response = await fetch(`${OLLAMA_URL}/api/embed`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            model: EMBEDDING_MODEL,
            input: inputs,
            truncate: false
        }),
        signal: AbortSignal.timeout(180000)
    });

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`Erro ao gerar embeddings: ${error}`);
    }

    const data = await response.json();

    if (
        !Array.isArray(data.embeddings) ||
        data.embeddings.length !== inputs.length
    ) {
        throw new Error("Resposta inválida da API de embeddings.");
    }

    return data.embeddings;
}
