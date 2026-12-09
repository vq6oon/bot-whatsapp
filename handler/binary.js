export const name = "binary";

export function match(ctx) {
  return (
    ctx.text.startsWith(".biner ") ||
    ctx.text.startsWith(".textbinary ") ||
    ctx.text.startsWith(".binarytext ")
  );
}

const toBinary = (text) =>
  [...text]
    .map((character) => character.charCodeAt(0).toString(2).padStart(8, "0"))
    .join(" ");

export async function run({ text, sendText }) {
  if (text.startsWith(".biner ")) {
    const input = text.slice(7).trim();
    if (!input) return sendText("Format: .biner <text>\nExample: .biner hello");

    const perCharacter = [...input].map(
      (character) => `· ${character} → ${character.charCodeAt(0).toString(2).padStart(8, "0")}`,
    );

    return sendText(
      `· text to binary\n${perCharacter.join("\n")}\n\n· output: ${toBinary(input)}`,
    );
  }

  if (text.startsWith(".textbinary ")) {
    const input = text.slice(12).trim();
    if (!input) return sendText("Format: .textbinary <text>\nExample: .textbinary hello");
    return sendText(`· text: ${input}\n· binary: ${toBinary(input)}`);
  }

  const input = text.slice(12).trim();
  if (!input) return sendText("Format: .binary <code>\nExample: .binary 01001000 01101001");
  try {
    const decodedText = input
      .split(" ")
      .map((binary) => String.fromCharCode(parseInt(binary, 2)))
      .join("");
    return sendText(`· binary: ${input}\n· text: ${decodedText}`);
  } catch {
    return sendText("✗ Invalid binary format.");
  }
}
