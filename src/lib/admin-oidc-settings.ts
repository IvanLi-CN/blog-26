import { z } from "zod";

export const adminOidcSettingsUpdateSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  providerName: z.string().trim().min(1).max(80),
  issuer: z.string().trim().min(1).max(2048),
  clientId: z.string().trim().min(1).max(512),
  clientSecret: z.string().max(4096).optional(),
  clearClientSecret: z.boolean().optional(),
  redirectUri: z.string().trim().min(1).max(2048),
  scopes: z.string().trim().min(1).max(512),
  portalUrl: z.string().trim().max(2048).optional(),
});

export type AdminOidcSettingsUpdateInput = z.infer<typeof adminOidcSettingsUpdateSchema>;

export type AdminOidcSettingsPayload = {
  revision: number;
  updatedAt: number | null;
  source: "environment" | "database";
  settings: {
    providerName: string;
    issuer: string;
    clientId: string;
    clientSecretConfigured: boolean;
    clientSecretStored: boolean;
    clientSecretSource: "database" | "environment" | "none";
    redirectUri: string;
    scopes: string;
    portalUrl: string;
    adminEmail: string;
  };
  status: {
    configured: boolean;
    missing: string[];
    invalid: string[];
  };
};
