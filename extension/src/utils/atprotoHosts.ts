// ABOUTME: Hand-picked Atmosphere account hosts people can make an account with before linking.
// ABOUTME: Each runs its own sign-up; we only send people there and get them back through sign-in.

export interface AtmosphereHost {
  id: string;
  name: string;
  /** The PDS (or entryway) we start sign-in at. */
  url: string;
  domain: string;
  country: string;
  note?: string;
}

export const ATMOSPHERE_HOSTS: readonly AtmosphereHost[] = [
  {
    id: "bluesky",
    name: "Bluesky",
    url: "https://bsky.social",
    domain: "bsky.social",
    country: "United States",
    note: "most people start here",
  },
  {
    id: "blacksky",
    name: "Blacksky",
    url: "https://blacksky.app",
    domain: "blacksky.app",
    country: "United States",
  },
  {
    id: "eurosky",
    name: "Eurosky",
    url: "https://eurosky.social",
    domain: "eurosky.social",
    country: "Germany",
  },
  {
    id: "selfhosted",
    name: "selfhosted.social",
    url: "https://selfhosted.social",
    domain: "selfhosted.social",
    country: "United States",
  },
  {
    id: "npmx",
    name: "npmx",
    url: "https://npmx.social",
    domain: "npmx.social",
    country: "Germany",
  },
];

export function findAtmosphereHost(id: string | null): AtmosphereHost | null {
  return ATMOSPHERE_HOSTS.find((host) => host.id === id) ?? null;
}
