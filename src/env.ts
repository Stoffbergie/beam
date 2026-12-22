import type { Beam } from "./beam";

export type Env = {
  ASSETS: Fetcher;
  BEAMS: DurableObjectNamespace<Beam>;
  TUNNEL_DOMAIN: string;
};
