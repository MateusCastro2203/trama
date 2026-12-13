export type WebResponse = { status: number; headers: Record<string, string | undefined>; body: Buffer };
export type WebDeps = {
  /** Every address a host name resolves to. */
  resolve(hostname: string): Promise<string[]>;
  /** One GET, connected to `address` and to nothing else. */
  request(url: URL, address: string): Promise<WebResponse>;
};
export function isPublicAddress(address: string): boolean;
export function htmlToText(html: string): string;
export function createWeb(deps: WebDeps): {
  fetchPage(args: { url?: unknown; start?: unknown }): Promise<string>;
  searchWikipedia(args: { query?: unknown; language?: unknown }): Promise<string>;
};
