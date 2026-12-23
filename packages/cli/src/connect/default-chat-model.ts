/**
 * Which of a custom provider's models chat starts on when the person has not named one. Both choices read the ids
 * only, and leave out what the name says is not a chat model (an image, speech or embedding model).
 *
 * A server's `/models` list comes in any order, so {@link defaultChatModel} does not depend on it: it prefers a model
 * Omega already uses as a built-in vendor's default. The order of models.json is the person's own, so
 * {@link firstChatModel} keeps it, and a model added later does not change the one chat starts on.
 */
import { VENDOR_PROFILES } from "./vendor-metadata.js";

/** Words of a model id (split at anything but letters and digits) that name something other than a chat model. */
const NOT_CHAT_WORD =
  /^(?:embed(?:ding|dings|der)?|rerank(?:er)?|colbert|minilm|bge|gte|clip|moderation|guard|shieldgemma|tts|stt|asr|whisper|transcribe|transcription|speech|voice|audio|realtime|music|musicgen|lyria|image|images|imagen|imagine|img2img|txt2img|inpaint|dalle|dall|sdxl|sd3|diffusion|flux|midjourney|kling|video|sora|veo|davinci|babbage)\d*$/;

/** Whether the id says the model does not chat (`tts-1`, `text-embedding-3-small`, `dall-e-3`, `sora-2`). */
export function looksLikeNonChatModel(id: string): boolean {
  return id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => NOT_CHAT_WORD.test(word));
}

/** The last part of an id: `meta-llama/Llama-3.3-70B-Instruct` is listed bare by some servers. */
const lastPart = (id: string): string => id.slice(id.lastIndexOf("/") + 1).toLowerCase();

/** The model to start on among the entries of a file, or undefined when none looks like a chat model. */
export function firstChatModel(ids: readonly string[]): string | undefined {
  return ids.find((id) => !looksLikeNonChatModel(id));
}

/** The model to start on among the ids a server lists, or undefined when none looks like a chat model. */
export function defaultChatModel(ids: readonly string[]): string | undefined {
  const chat = ids
    .filter((id) => !looksLikeNonChatModel(id))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const { defaultModel } of Object.values(VENDOR_PROFILES)) {
    const known = chat.find((id) => lastPart(id) === lastPart(defaultModel));
    if (known !== undefined) return known;
  }
  return chat[0];
}
