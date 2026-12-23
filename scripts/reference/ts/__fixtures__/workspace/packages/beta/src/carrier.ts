/** Names a type of another package through an inline import, so the name is not in scope where the type is inferred. */
export interface Carrier {
  readonly id: string;
  readonly boxed?: import("@fixture/alpha").Box<number>;
}

export function carrier(): Carrier {
  return { id: "c" };
}
