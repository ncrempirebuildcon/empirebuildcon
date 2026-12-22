/**
 * lib/edge.ts: where the visitor's IP comes from (D-061). On Netlify the proxy runs in an Edge
 * Function, where Netlify moves x-nf-client-connection-ip into Netlify.context.ip.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_IP_HEADER, EDGE_KEY_HEADER, edgeHeaders, visitorIp } from "../src/lib/edge";

const KEY = "k".repeat(40);

function headers(map: Record<string, string>): (name: string) => string | null {
  return (name) => map[name] ?? null;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("visitorIp", () => {
  it("takes Netlify's context IP at the edge, where the header is gone", () => {
    vi.stubGlobal("Netlify", { context: { ip: "198.51.100.7" } });
    expect(visitorIp(headers({}))).toBe("198.51.100.7");
  });

  it("prefers Netlify's context IP over any header copy", () => {
    vi.stubGlobal("Netlify", { context: { ip: "198.51.100.7" } });
    expect(visitorIp(headers({ "x-nf-client-connection-ip": "203.0.113.66" }))).toBe(
      "198.51.100.7",
    );
  });

  it("falls back to Netlify's header where there is no context", () => {
    expect(visitorIp(headers({ "x-nf-client-connection-ip": " 203.0.113.9 " }))).toBe(
      "203.0.113.9",
    );
  });

  it("falls back to the header when the context has no IP or its getter throws", () => {
    vi.stubGlobal("Netlify", { context: null });
    expect(visitorIp(headers({ "x-nf-client-connection-ip": "203.0.113.9" }))).toBe("203.0.113.9");
    vi.stubGlobal("Netlify", {
      get context(): never {
        throw new Error("outside a request");
      },
    });
    expect(visitorIp(headers({ "x-nf-client-connection-ip": "203.0.113.9" }))).toBe("203.0.113.9");
  });

  it("reads only the configured header when it isn't Netlify's (e.g. Cloudflare in front)", () => {
    vi.stubEnv("CLIENT_IP_SOURCE_HEADER", "CF-Connecting-IP");
    vi.stubGlobal("Netlify", { context: { ip: "104.16.0.1" } });
    expect(visitorIp(headers({ "cf-connecting-ip": "198.51.100.20" }))).toBe("198.51.100.20");
    expect(visitorIp(headers({}))).toBeUndefined();
  });

  it("never reads X-Forwarded-For, which the visitor can write", () => {
    expect(visitorIp(headers({ "x-forwarded-for": "203.0.113.1" }))).toBeUndefined();
  });

  it("treats an empty setting as the default", () => {
    vi.stubEnv("CLIENT_IP_SOURCE_HEADER", "");
    vi.stubGlobal("Netlify", { context: { ip: "198.51.100.7" } });
    expect(visitorIp(headers({}))).toBe("198.51.100.7");
  });
});

describe("edgeHeaders", () => {
  it("adds nothing without the edge key (local development)", () => {
    vi.stubEnv("EDGE_PROXY_KEY", "");
    vi.stubGlobal("Netlify", { context: { ip: "198.51.100.7" } });
    expect(edgeHeaders(headers({}))).toEqual({});
  });

  it("adds the key and the Netlify context IP", () => {
    vi.stubEnv("EDGE_PROXY_KEY", KEY);
    vi.stubGlobal("Netlify", { context: { ip: "2001:db8::5" } });
    expect(edgeHeaders(headers({}))).toEqual({
      [EDGE_KEY_HEADER]: KEY,
      [CLIENT_IP_HEADER]: "2001:db8::5",
    });
  });

  it("adds only the key when the host gave no IP", () => {
    vi.stubEnv("EDGE_PROXY_KEY", KEY);
    expect(edgeHeaders(headers({}))).toEqual({ [EDGE_KEY_HEADER]: KEY });
  });
});
