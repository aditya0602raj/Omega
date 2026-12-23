import { describe, expect, it } from "vitest";
import { redactToolOutputText } from "./sensitive-text-redaction.js";
import { renderToolResultCard } from "./stream-records.js";

const VALUE = "Zq8vT2nLw5Rk9XbC4mHd";

const ordinary: readonly string[] = [
  "const token = getToken();",
  "const token = await getToken(user);",
  "  password: string;",
  "  password?: string;",
  "  readonly apiKey: string | undefined;",
  "authorization: none",
  "authorization: basic",
  "token: null,",
  "this.token = token;",
  "this.password = options.password;",
  "return { token: accessToken, user };",
  "login(user, password=password)",
  "client = Client(api_key=settings.api_key)",
  'api_key = os.environ["SERVICE_API_KEY"]',
  "apiKey: process.env.SERVICE_API_KEY,",
  "secret: ${{ secrets.DEPLOY_SECRET }}",
  "password: {{ .Values.password }}",
  "API_KEY=$SERVICE_KEY",
  'password: "Enter your password",',
  'token: "Token expired",',
  '"password": { "type": "string" },',
  '"token": "string",',
  "tokenizer: gpt2",
  "maxTokens: 4096,",
  "tokens: 1234",
  "TOKEN_TYPE=bearer",
  "SECRET_FILE=/run/secrets/db",
  'passwordField: "new-password",',
  'if (token === "") return;',
  "if (!password) throw new Error();",
  "  -p, --password string   Password",
  "  --token <token>   the token to use",
  "  --token-file path   read the token from a file",
  "use --password when asked",
  "Authorization: Bearer <token>",
  "headers.authorization = `Bearer ${token}`;",
  "the bearer of this letter",
  "grep -r bearer /etc/hosts",
  "Basic authentication is off",
  "def login(self, username: str, password: str) -> Token:",
  "let secret = generate_secret(32);",
  "val token = request.header(name)",
  "token := newToken()",
  "Check saved credentials: run `omega auth status`",
  "password = getpass.getpass()",
  "access_token = response.json()[0]",
];

const written: readonly (readonly [text: string, hidden: string])[] = [
  [`API_KEY=${VALUE}`, VALUE],
  [`export SERVICE_TOKEN=${VALUE}`, VALUE],
  [`export API_KEY="${VALUE} more"`, VALUE],
  [`token: ${VALUE}`, VALUE],
  [`  "apiKey": "${VALUE}",`, VALUE],
  [`const token = "${VALUE}";`, VALUE],
  ["password=hunter2x", "hunter2x"],
  ["password: hunter2x", "hunter2x"],
  ["password = hunter2x", "hunter2x"],
  ["DB_PASSWORD=correcthorse", "correcthorse"],
  ["DB_PASSWORD_PROD=hunter2x", "hunter2x"],
  ["db_password=correcthorse", "correcthorse"],
  ["password: correcthorse", "correcthorse"],
  ['  "password": "correcthorse",', "correcthorse"],
  ['passphrase = "correct horse battery"', "horse"],
  ["const dbPassword = 'hunter2x';", "hunter2x"],
  ["login failed token=ab12cd34 user=7", "ab12cd34"],
  ["ran tool --password hunter2x --verbose", "hunter2x"],
  [`ran tool --token=${VALUE} go`, VALUE],
  [`Authorization: Bearer ${VALUE}`, VALUE],
  [`curl -H "Authorization: Bearer ${VALUE}"`, VALUE],
  ["Authorization: Bearer ab12cd34ef", "ab12cd34ef"],
  ["Authorization: Basic bWU6aHVudGVyMng=", "bWU6aHVudGVyMng"],
  [`postgres://me:${VALUE}@db.test/app`, VALUE],
  ["postgres://me:hunter2x@db.test/app", "hunter2x"],
  ["password: p@ss.word!", "p@ss"],
];

function card(text: string): string {
  const result = {
    id: "c1",
    name: "shell",
    ok: true,
    content: { exitCode: 0, stdout: `${text}\n`, stderr: "" },
  };
  return renderToolResultCard(result as never);
}

describe("what a tool printed", () => {
  it.each(ordinary)("stays as it is: %s", (line) => {
    expect(redactToolOutputText(line)).toBe(line);
    expect(card(line)).toContain(`out: ${line.trim().replace(/\s+/gu, " ")}`);
  });

  it("stays as it is when the lines stand together", () => {
    const text = ordinary.join("\n");
    expect(redactToolOutputText(text)).toBe(text);
  });

  it.each(written)("hides the value in %s", (line, hidden) => {
    expect(redactToolOutputText(line)).toContain("[redacted]");
    expect(redactToolOutputText(line)).not.toContain(hidden);
    expect(card(line)).not.toContain(hidden);
    const among = `${ordinary.join("\n")}\nit isn't "done\n${line}\n${ordinary[8]}`;
    expect(redactToolOutputText(among)).not.toContain(hidden);
    const once = redactToolOutputText(line);
    expect(redactToolOutputText(once)).toBe(once);
  });
});
