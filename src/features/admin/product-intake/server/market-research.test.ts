import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getScopeSearcher,
  MarketResearchError,
  researchMarket,
  type ScopeSearcher,
} from "./market-research";

const today = new Date("2026-12-01T10:00:00Z");

describe("researchMarket", () => {
  it("passes the English name on the pack as a hint and widens only while evidence is thin", async () => {
    const calls: Array<Parameters<ScopeSearcher>[0]> = [];
    const search: ScopeSearcher = async (input) => {
      calls.push(input);
      return { observations: [], searchedUrls: [] };
    };
    const result = await researchMarket(
      { nameAr: "سائل جلي", nameEn: "Dish Soap", size: "1 لتر" },
      search,
      today,
    );
    expect(calls.map((call) => call.scope)).toEqual([
      "west_bank",
      "palestine",
      "region",
    ]);
    expect(calls[0]!.alsoKnownAs).toBe("Dish Soap");
    expect(calls[0]!.query).toBe("سائل جلي 1 لتر");
    expect(result.summary.sufficient).toBe(false);
    expect(result.summary.medianAgorot).toBeNull();
  });

  it("never counts a price whose page the search did not return", async () => {
    const search: ScopeSearcher = async () => ({
      searchedUrls: ["https://a.example/p"],
      observations: [
        {
          storeName: "A",
          url: "https://a.example/p",
          priceAgorot: 1_000,
          sizeText: "1 لتر",
          packText: "",
          isOffer: false,
          deliveryFeeAgorot: null,
          pageDate: null,
        },
        {
          storeName: "Invented",
          url: "https://made-up.example/x",
          priceAgorot: 1_200,
          sizeText: "1 لتر",
          packText: "",
          isOffer: false,
          deliveryFeeAgorot: null,
          pageDate: null,
        },
      ],
    });
    const result = await researchMarket(
      { nameAr: "سائل جلي", size: "1 لتر" },
      search,
      today,
    );
    const invented = result.observations.find((item) =>
      item.url.includes("made-up"),
    );
    expect(invented?.exclusionReason).toBe("unverified_source");
    expect(result.summary.sufficient).toBe(false);
  });
});

describe("OpenAI web search fallback", () => {
  const env = { ...process.env };
  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.AI_FAKE_MODE;
    process.env.OPENAI_API_KEY = "test-key";
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
  });

  it("keeps only sources the search returned or cited", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output: [
          {
            type: "web_search_call",
            action: { sources: [{ url: "https://shop.example/item/1/" }] },
          },
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: '```json\n{"prices":[{"storeName":"Shop","url":"https://shop.example/item/1","priceIls":12.5,"sizeText":"1 لتر","packText":"","isOffer":false,"deliveryFeeIls":null,"pageDate":null}]}\n```',
                annotations: [
                  { type: "url_citation", url: "https://cited.example/a" },
                ],
              },
            ],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const findings = await getScopeSearcher()({
      query: "سائل جلي",
      kind: "name",
      scope: "west_bank",
      alsoKnownAs: "Dish Soap",
    });
    expect(findings.searchedUrls).toEqual([
      "https://shop.example/item/1",
      "https://cited.example/a",
    ]);
    expect(findings.observations).toEqual([
      expect.objectContaining({ priceAgorot: 1_250, sizeText: "1 لتر" }),
    ]);
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string,
    );
    expect(body.tools[0].type).toBe("web_search");
    expect(body.input).toContain("Dish Soap");
  });

  it("reports a failed search instead of guessing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );
    await expect(
      getScopeSearcher()({ query: "سائل جلي", kind: "name", scope: "west_bank" }),
    ).rejects.toBeInstanceOf(MarketResearchError);
  });
});

describe("researchMarket de-duplication", () => {
  it("counts a page found in two scopes once", async () => {
    const page = {
      storeName: "A",
      url: "https://a.example/p",
      priceAgorot: 1_000,
      sizeText: "1 لتر",
      packText: "",
      isOffer: false,
      deliveryFeeAgorot: null,
      pageDate: null,
    };
    const search: ScopeSearcher = async () => ({
      searchedUrls: ["https://a.example/p"],
      observations: [page, { ...page, url: "https://a.example/p/" }],
    });
    const result = await researchMarket(
      { nameAr: "سائل جلي", size: "1 لتر" },
      search,
      today,
    );
    expect(result.observations).toHaveLength(1);
    expect(result.summary.sufficient).toBe(false);
  });
});
