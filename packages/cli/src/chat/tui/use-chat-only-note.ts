import { useEffect, useRef } from "react";
import { CLAUDE_CODE_CHAT_ONLY_NOTE } from "../claude-code-tool-markup.js";

/**
 * On the claude-code backend the model chats but runs no tools. The welcome box says so when the session starts there
 * ({@link Branding}'s `chatOnly`), but it is drawn once, so a switch afterwards (setup connecting the subscription,
 * `/model`) would leave it promising "runs tools". This adds {@link CLAUDE_CODE_CHAT_ONLY_NOTE} to the transcript
 * once, at the first switch, and never when the box already said it.
 */
export function useChatOnlyNote(
  chatOnly: boolean,
  dispatch: (action: { readonly type: "system"; readonly text: string }) => void,
): void {
  const boxSaidIt = useRef(chatOnly);
  const said = useRef(false);
  useEffect(() => {
    if (!chatOnly || boxSaidIt.current || said.current) return;
    said.current = true;
    dispatch({ type: "system", text: CLAUDE_CODE_CHAT_ONLY_NOTE });
  }, [chatOnly, dispatch]);
}
