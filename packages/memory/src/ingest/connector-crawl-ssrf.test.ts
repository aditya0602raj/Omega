import { describe, expect, it } from "vitest";
import { httpCrawlFetch } from "./connector-crawl.js";

describe("httpCrawlFetch public URL and redirect SSRF guard", () => {
  it("refuses loopback, private, link-local, multicast, NAT64, 6to4, and trailing-dot local seeds by default", async () => {
    const crawl = httpCrawlFetch();
    await expect(crawl("http://127.0.0.1:8081/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://224.0.0.1/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://localhost:3000/")).rejects.toThrow(/private or local host/i);
    await expect(crawl("http://localhost./")).rejects.toThrow(/private or local host/i);
    await expect(crawl("http://service.internal./")).rejects.toThrow(/private or local host/i);
    await expect(crawl("http://[::ffff:127.0.0.1]:8081/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://[::ffff:169.254.169.254]/latest/meta-data/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://[fe81::1]/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://[64:ff9b::127.0.0.1]/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://[2002:7f00:0001::1]/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://[ff02::1]/")).rejects.toThrow(/private or loopback/i);
  });

  it("refuses a 302 redirect from a public IP to 127.0.0.1", async () => {
    let calls = 0;
    const crawl = httpCrawlFetch({
      fetchImpl: (async () => {
        calls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8081/internal" }
        });
      }) as typeof fetch
    });
    await expect(crawl("http://93.184.216.34/start")).rejects.toThrow(/private or loopback/i);
    expect(calls).toBe(1);
  });

  it("strips Authorization, Proxy-Authorization, and Cookie on cross-origin redirects while preserving them on same-origin redirects", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const crawl = httpCrawlFetch({
      headers: {
        Authorization: "Bearer secret-token",
        "Proxy-Authorization": "Basic proxy-creds",
        Cookie: "sid=abc",
        "X-Custom": "keep-me"
      },
      fetchImpl: (async (url, init) => {
        seenHeaders.push({ ...(init?.headers as Record<string, string>) });
        const u = String(url);
        if (u === "http://93.184.216.34/start") {
          return new Response(null, { status: 302, headers: { location: "http://93.184.216.34/same-origin" } });
        }
        if (u === "http://93.184.216.34/same-origin") {
          return new Response(null, { status: 302, headers: { location: "http://1.1.1.1/cross-origin" } });
        }
        if (u === "http://1.1.1.1/cross-origin") {
          return new Response(null, { status: 302, headers: { location: "http://93.184.216.34/back-to-origin" } });
        }
        return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
      }) as typeof fetch
    });

    const res = await crawl("http://93.184.216.34/start");
    expect(res.status).toBe(200);
    expect(seenHeaders).toHaveLength(4);
    // Hop 0 & Hop 1 (same origin): credentials preserved
    expect(seenHeaders[0]!["Authorization"]).toBe("Bearer secret-token");
    expect(seenHeaders[1]!["Authorization"]).toBe("Bearer secret-token");
    expect(seenHeaders[1]!["Cookie"]).toBe("sid=abc");
    // Hop 2 (cross origin): sensitive headers stripped, custom preserved
    expect(seenHeaders[2]!["Authorization"]).toBeUndefined();
    expect(seenHeaders[2]!["Proxy-Authorization"]).toBeUndefined();
    expect(seenHeaders[2]!["Cookie"]).toBeUndefined();
    expect(seenHeaders[2]!["X-Custom"]).toBe("keep-me");
    // Hop 3 (redirected back after crossing origin): stays stripped
    expect(seenHeaders[3]!["Authorization"]).toBeUndefined();
    expect(seenHeaders[3]!["Cookie"]).toBeUndefined();
  });
});
