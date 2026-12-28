export type Origins = {
  console: string;
  api: string;
  movego: string;
  skyroute: string;
  coaststay: string;
  faultTtlSeconds?: number;
};

const LOCAL: Origins = {
  console: "http://localhost:8080",
  api: "http://127.0.0.1:8090",
  movego: "http://127.0.0.1:8081",
  skyroute: "http://127.0.0.1:8082",
  coaststay: "http://127.0.0.1:8083",
};

function read(): Origins {
  if (typeof document === "undefined") return LOCAL;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="afterstate-origins"]');
  return meta ? { ...LOCAL, ...(JSON.parse(meta.content) as Partial<Origins>) } : LOCAL;
}

export const ORIGINS = read();
