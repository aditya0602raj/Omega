/**
 * The OpenAI models used where nobody chose one. Change them here only. `standard` is the default of the OpenAI API
 * route (chat, sign-in and `--backend openai`); `small` is the default of the editor server (ACP), the code worker,
 * the Studio samples and the Future AGI gateway.
 *
 * A file that cannot import this package repeats the value; `openai-default-model.test.ts` in the CLI package holds
 * each copy to this one. A saved or named model is never replaced.
 */
export const OPENAI_DEFAULT_MODELS: { readonly standard: string; readonly small: string } =
  Object.freeze({
    standard: "gpt-6.2-sol",
    small: "gpt-4o-mini",
  });
