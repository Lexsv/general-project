// Product copy can change independently of the existing storage identity.
const name = "RAG Knowledge Base Laboratory";

export const appConfig = Object.freeze({
  name,
  displayTitle: name,
  id: "day21",
});

const host = "127.0.0.1";
const apiPort = 3021;
export const localServer = Object.freeze({
  host,
  apiPort,
  apiOrigin: `http://${host}:${apiPort}`,
  uiPort: 5185,
});
