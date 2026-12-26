/** The scripts whose words are written with the joiner or the non-joiner between their letters and marks. */
const JOINING = ["Arab", "Syrc", "Nkoo", "Mong", "Deva", "Beng", "Guru", "Gujr", "Orya", "Taml", "Telu", "Knda", "Mlym", "Sinh", "Khmr", "Mymr"];
const JOINED_LETTER = String.raw`(?=[${JOINING.map((script) => String.raw`\p{scx=${script}}`).join("")}])[\p{L}\p{M}]`;

/** A sign that is drawn as nothing on its own stays unshown only where it belongs to the sign before it. */
const BELONGING = [
  // The joiner inside an emoji.
  String.raw`(?<=\p{Extended_Pictographic}[\u{fe0f}\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})`,
  String.raw`(?<=${JOINED_LETTER})[\u200c\u200d](?=${JOINED_LETTER})`,
  // Variation selectors: of an emoji or a keycap, of a Han letter, of a Mongolian letter.
  String.raw`(?<=[\p{Extended_Pictographic}#*0-9])[\ufe0e\ufe0f]`,
  String.raw`(?<=\p{Script=Han})[\ufe00-\ufe02\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=\p{Script=Mongolian})[\u180b-\u180d\u180f]`,
];

/** Signs a page draws as nothing or that turn the order of the text around them, among them all that Unicode says are ignored when drawn, and the blank of Braille. */
export const UNSEEN = new RegExp(String.raw`(?!${BELONGING.join("|")})(?![\n\t])[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]`, "gu");

export const signNumber = (sign: string): string => `U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
