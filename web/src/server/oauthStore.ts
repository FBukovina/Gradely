import type { StoredWebSession } from "./store.ts";

type OAuthActions = {
  "oauth-register": [{ id: string; redirectUris: string[] }, { ok: true }];
  "oauth-client": [{ id: string }, string[] | null];
  "oauth-begin": [{
    clientId: string;
    clientName: string;
    redirectUri: string;
    state: string | null;
    pkce: string;
    scope: string | null;
    resource: string;
    qrHash: string;
    bindingHash: string;
  }, { id: string }];
  "oauth-complete": [{
    id: string; bindingHash: string; codeHash: string; demo: boolean;
  }, { redirectUri: string; state: string | null } | null];
  "oauth-exchange": [{
    grant: "authorization_code" | "refresh_token";
    clientId: string;
    resource: string;
    hash: string;
    redirectUri: string | null;
    pkce: string | null;
    accessHash: string;
    refreshHash: string;
  }, { scope: string | null } | null];
  "oauth-session": [{ hash: string; resource: string }, StoredWebSession | null];
};

export type OAuthStore = <K extends keyof OAuthActions>(
  action: K, payload: OAuthActions[K][0],
) => Promise<OAuthActions[K][1]>;
