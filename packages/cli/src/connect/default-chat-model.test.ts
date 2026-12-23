import { describe, expect, it } from "vitest";
import { defaultChatModel, looksLikeNonChatModel } from "./default-chat-model.js";
import { VENDOR_PROFILES } from "./vendor-metadata.js";

describe("which listed model chat starts on", () => {
  it("knows image, video, speech, embedding, ranking and moderation models by their ids", () => {
    for (const id of [
      "dall-e-3",
      "gpt-image-1",
      "imagen-4.0-generate-001",
      "grok-imagine-video-1.5",
      "black-forest-labs/FLUX.1-schnell",
      "stable-diffusion-3.5-large",
      "stabilityai/sdxl-turbo",
      "sora-2",
      "veo3",
      "tts-1",
      "gpt-4o-mini-tts",
      "whisper-1",
      "whisper-large-v3-turbo",
      "gpt-4o-transcribe",
      "gpt-realtime",
      "gpt-audio-mini",
      "text-embedding-3-small",
      "nomic-embed-text",
      "all-minilm:l6-v2",
      "BAAI/bge-m3",
      "rerank-v3.5",
      "omni-moderation-latest",
      "meta-llama/Llama-Guard-4-12B",
      "davinci-002",
    ])
      expect([id, looksLikeNonChatModel(id)]).toEqual([id, true]);
  });

  it("leaves chat models alone, every built-in vendor's default among them", () => {
    for (const id of [
      ...Object.values(VENDOR_PROFILES).map((profile) => profile.defaultModel),
      "qwen2.5-vl-72b-instruct",
      "pixtral-12b",
      "o4-mini",
      "command-r-plus",
      "gemma3:27b",
      "gpt-oss-safeguard-20b",
    ])
      expect([id, looksLikeNonChatModel(id)]).toEqual([id, false]);
  });

  it("does not depend on the order of the list", () => {
    const ids = ["tts-1", "zeta-chat", "model-10", "model-9", "dall-e-3"];
    expect(defaultChatModel(ids)).toBe("model-9");
    expect(defaultChatModel([...ids].reverse())).toBe("model-9");
  });

  it("prefers a model a built-in vendor starts on, under any publisher prefix", () => {
    expect(defaultChatModel(["a-model", "openai/gpt-4o", "tts-1"])).toBe("openai/gpt-4o");
  });

  it("picks nothing when no id looks like a chat model", () => {
    expect(defaultChatModel(["tts-1", "whisper-1"])).toBeUndefined();
    expect(defaultChatModel([])).toBeUndefined();
  });
});
