# Backend image, targeted at Google Cloud Run.
#
# Cloud Run specifics this file satisfies:
#   * the container must listen on $PORT, which Cloud Run injects (8080 by default)
#   * the container filesystem is in-memory, so anything written at runtime counts
#     against the instance memory limit - production therefore uses VECTOR_BACKEND=pgvector
#     and never writes the Chroma store (see DEPLOYMENT.md)
#   * cold starts are charged to the first request, so the embedding model is baked into
#     the image rather than downloaded on boot
FROM python:3.11-slim

# Build tools some wheels still need; removed in the same layer to keep the image small.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
    && rm -rf /var/lib/apt/lists/*

# Run as a non-root user. Cloud Run does not require it, but nothing here needs root.
RUN useradd -m -u 1000 app
USER app
ENV HOME=/home/app \
    PATH=/home/app/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    # sentence-transformers/HF downloads land here; must be user-writable.
    HF_HOME=/home/app/.cache/huggingface \
    # Only consulted when VECTOR_BACKEND=chroma; kept writable for local `docker run`.
    CHROMA_DIR=/home/app/src/data/chroma

WORKDIR /home/app/src

# CPU-only torch first. The default wheel bundles CUDA and is ~2GB; the CPU build is a
# fraction of that, and this image never sees a GPU. Its own layer so that a change to
# requirements.txt doesn't re-download it.
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu

COPY --chown=app requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=app . .

# Pre-download the embedding model at build time. Without this the first request after a
# cold start pays for a ~90MB download and the service looks hung.
RUN python -c "from sentence_transformers import SentenceTransformer; \
    SentenceTransformer('BAAI/bge-small-en-v1.5')"

# The model is in the image now, so the container never needs huggingface.co again.
# Offline mode drops a network round-trip from every cold start and makes startup
# independent of the Hub being reachable. Deliberately set AFTER the download above --
# setting it earlier would make that RUN fail. No HF_TOKEN is needed at runtime.
ENV HF_HUB_OFFLINE=1

# Documentation only - Cloud Run routes to $PORT regardless, and supplies it at runtime.
EXPOSE 8080

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
