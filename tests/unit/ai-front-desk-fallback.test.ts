import { afterEach, describe, expect, it, vi } from "vitest";
import { matchesKnowledge, mentions, smallTalkReply } from "@/lib/ai-faq-match";
import { answerFromModel, isGroundedAnswer, redactContactDetails } from "@/lib/ai-front-desk-fallback";

const brain = {
  business: { name: "Mama Njeri Cakes", location: "Thika", openingHours: "Mon-Sat 8am-6pm" },
  products: [], services: [], faqs: [], knowledge: [], promotions: [],
  delivery: { deliveryEnabled: false, zones: [] }, policies: {}, paymentMethods: { publicInfo: null },
} as any;

const reply = (answer: unknown) =>
  vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] })));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("FAQ matching", () => {
  it("does not match a greeting inside another word", () => {
    expect(matchesKnowledge("hi", "Which days do you deliver?")).toBe(false);
  });
  it("matches a whole question or a specific phrase", () => {
    expect(matchesKnowledge("Do you offer warranty?", "Do you offer warranty")).toBe(true);
    expect(matchesKnowledge("warranty", "Do you offer warranty?")).toBe(true);
  });
});

describe("front desk model fallback", () => {
  it("does nothing without a key", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("GOOGLE_API_KEY", "");
    const fetchMock = reply({ answerable: true, answer: "Yes." });
    vi.stubGlobal("fetch", fetchMock);
    expect(await answerFromModel({ businessId: "a", message: "Is there parking?", brain })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a grounded answer and rejects invented numbers", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-not-real");
    vi.stubGlobal("fetch", reply({ answerable: true, answer: "We are in Thika." }));
    expect(await answerFromModel({ businessId: "b", message: "Which town?", brain })).toBe("We are in Thika.");
    vi.stubGlobal("fetch", reply({ answerable: true, answer: "It costs KES 500." }));
    expect(await answerFromModel({ businessId: "b", message: "Parking fee?", brain })).toBeNull();
  });

  it("falls back when the model declines or fails", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-not-real");
    vi.stubGlobal("fetch", reply({ answerable: false, answer: "" }));
    expect(await answerFromModel({ businessId: "c", message: "Is there parking?", brain })).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    expect(await answerFromModel({ businessId: "c", message: "Is there parking?", brain })).toBeNull();
  });

  it("removes contact details and checks numbers", () => {
    expect(redactContactDetails("call 0712 345 678 or a@b.co.ke")).toBe("call [number] or [email]");
    expect(isGroundedAnswer("KES 1,500", "Product: Cake | KES 1500")).toBe(true);
  });
});

describe("front desk replies", () => {
  it("answers a bare greeting or thank-you, and nothing longer", () => {
    expect(smallTalkReply("Hi!", "Mama Njeri Cakes")).toContain("Welcome to Mama Njeri Cakes");
    expect(smallTalkReply("Habari yako", "Mama Njeri Cakes")).toContain("Karibu");
    expect(smallTalkReply("Asante sana", "Mama Njeri Cakes")).toContain("Karibu");
    expect(smallTalkReply("hi, how much is a cake?", "Mama Njeri Cakes")).toBeNull();
    expect(smallTalkReply("sasa mnafungua saa ngapi", "Mama Njeri Cakes")).toBeNull();
  });

  it("matches opening times written either way, and rejects other times", () => {
    const facts = "Opening hours: Mon-Sat 8am-6pm";
    expect(isGroundedAnswer("We open at 8:00 AM and close at 6 p.m.", facts)).toBe(true);
    expect(isGroundedAnswer("We are open 08:00 to 18:00.", facts)).toBe(true);
    expect(isGroundedAnswer("We close at 8pm.", facts)).toBe(false);
    expect(isGroundedAnswer("We open at 9:00.", facts)).toBe(false);
  });

  it("does not let a one-word filler title match any message", () => {
    expect(matchesKnowledge("tell me about your cakes", "About", "We bake in Thika")).toBe(false);
    expect(matchesKnowledge("About", "About", "We bake in Thika")).toBe(true);
  });

  it("recognises a feature the business describes", () => {
    expect(mentions("A cafe with outdoor seating.", "outdoor seating")).toBe(true);
    expect(mentions("A cafe.", "outdoor seating")).toBe(false);
  });
});
