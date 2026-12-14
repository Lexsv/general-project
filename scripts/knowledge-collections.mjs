import { collections, defaultEmbeddingModel } from "../shared/embedding-config.ts";
import { selectModel } from "../backend/knowledge-embeddings.mjs";
import { QdrantVectorStore } from "../backend/knowledge-vector-store.mjs";
const store = QdrantVectorStore.configured();
for (const name of Object.values(collections))
  console.log(
    await store.collection(
      name,
      selectModel(defaultEmbeddingModel),
      process.argv.includes("--initialize"),
    ),
  );
