// Byte-addressable tokenizer. A token is only complete when whitespace (or
// end-of-stream) terminates it, so a partial note such as "k60-" can never be
// applied as if it were "k60-0".
export class Tokenizer {
  constructor(onToken) {
    this.onToken = onToken;
    this.current = "";
    this.inComment = false;
  }

  get pending() {
    return this.current;
  }

  feed(text) {
    for (let i = 0; i < text.length; i++) this.feedChar(text[i]);
  }

  feedChar(ch) {
    if (this.inComment) {
      if (ch === "\n" || ch === "\r") {
        this.inComment = false;
        this.current = "";
      }
      return;
    }
    if (this.current === "" && ch === "#") {
      this.inComment = true;
      return;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      this.flush();
      return;
    }
    this.current += ch;
  }

  flush() {
    if (this.current === "") return;
    const token = this.current;
    this.current = "";
    this.onToken(token);
  }

  end() {
    this.flush();
  }
}

export function tokenize(text) {
  const tokens = [];
  const lexer = new Tokenizer((token) => tokens.push(token));
  lexer.feed(text);
  lexer.end();
  return tokens;
}
