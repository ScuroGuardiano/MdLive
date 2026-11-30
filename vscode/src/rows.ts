import * as vscode from "vscode";

/**
 * Okno edytora w wierszach ekranu, a nie w liniach źródła. Markdown ma domyślnie `editor.wordWrap: "on"`, a akapit
 * prozy to zwykle jedna linia źródła na kilka wierszy. Liczona w liniach wysokość kursora rozjeżdżała się z tym, co
 * widać: punkt listy (jeden wiersz) i zawinięty akapit (kilka) ważyły tyle samo.
 *
 * API VS Code nie podaje pikseli ani zawinięć. Podaje widoczne zakresy, a te zaczynają się od kolumny pierwszego
 * widocznego wiersza zawiniętej linii i kończą na kolumnie ostatniego, czyli dokładnie na granicach zawinięcia.
 * Szerokość dobieramy tak, żeby zawijanie po słowach (jak `editor.wrappingStrategy: "simple"`) trafiało w jak najwięcej
 * takich granic z ostatnich przewinięć, a wysokość okna w wierszach to wtedy liczba wierszy w widocznym zakresie.
 */
export class EditorRows {
  /** Widoczne fragmenty linii z ostatnich przewinięć. */
  private observations: Segment[][] = [];
  /** Dopasowana szerokość zawijania w kolumnach (Infinity: nic się nie zawija albo jeszcze nie wiadomo). */
  private fittedWidth = Infinity;
  /** Wysokość okna w wierszach, gdy znana. */
  private viewportRows: number | undefined;
  private fitTimer: NodeJS.Timeout | undefined;

  /** Nowy widoczny zakres. Zakres dochodzący do końca dokumentu nie mówi o wysokości okna: pod końcem jest pusty obszar. */
  observe(editor: vscode.TextEditor, visibleRanges: readonly vscode.Range[]): void {
    const document = editor.document;
    if (visibleRanges.length === 0) {
      return;
    }

    const atEnd = visibleRanges[visibleRanges.length - 1].end.line >= document.lineCount - 1;
    const segments: Segment[] = [];
    for (const range of visibleRanges) {
      for (let line = range.start.line; line <= range.end.line; line++) {
        const text = document.lineAt(line).text;
        segments.push({
          text,
          from: line === range.start.line ? range.start.character : 0,
          to: line === range.end.line ? range.end.character : text.length,
          atEnd,
        });
      }
    }

    this.observations.push(segments);
    // Ostatnie przewinięcia: po zmianie rozmiaru okna stare przestają pasować
    if (this.observations.length > 12) {
      this.observations.shift();
    }

    // Dopasowanie to setki szerokości razy granice: raz po przewijaniu, nie przy każdej klatce
    clearTimeout(this.fitTimer);
    this.fitTimer = setTimeout(() => this.fit(editor), this.viewportRows === undefined ? 0 : 150);
  }

  dispose(): void {
    clearTimeout(this.fitTimer);
  }

  /** Wysokość (0 góra, 1 dół) środka wiersza z pozycją `position`. Undefined, gdy pozycji nie widać. */
  heightOf(editor: vscode.TextEditor, visibleRanges: readonly vscode.Range[], position: vscode.Position): number | undefined {
    const layout = this.layout(editor, visibleRanges);
    const row = layout.rowOf(position);
    return row === undefined ? undefined : Math.min(1, Math.max(0, (row + 0.5) / layout.rows));
  }

  /** Linia źródła (1-based, ułamkowa: część zawiniętej linii) na wysokości `height` okna. */
  lineAt(editor: vscode.TextEditor, visibleRanges: readonly vscode.Range[], height: number): number | undefined {
    const layout = this.layout(editor, visibleRanges);
    return layout.lineAtRow(height * layout.rows);
  }

  /** Ułamkowa linia (1-based) środka wiersza z pozycją: zawinięta linia rozkłada się w podglądzie na swoje wiersze. */
  lineOf(editor: vscode.TextEditor, position: vscode.Position): number {
    const wrap = this.wrapper(editor)(editor.document.lineAt(position.line).text);
    return position.line + 1 + (wrap.rowOf(position.character) + 0.5) / wrap.rows;
  }

  /** Górna linia (1-based), przy której `line` (1-based, ułamkowa) wypada na wysokości `height`. */
  topLineFor(editor: vscode.TextEditor, visibleRanges: readonly vscode.Range[], line: number, height: number): number {
    const layout = this.layout(editor, visibleRanges);
    const wrap = this.wrapper(editor);
    const document = editor.document;
    let index = Math.min(document.lineCount - 1, Math.max(0, Math.floor(line - 1)));
    // Wiersze nad punktem: część linii docelowej nad nim i całe linie nad nią
    let rowsAbove = height * layout.rows - (line - 1 - index) * wrap(document.lineAt(index).text).rows;
    while (index > 0 && rowsAbove > 0) {
      index--;
      rowsAbove -= wrap(document.lineAt(index).text).rows;
    }

    return index + 1;
  }

  /** Szerokość zawijania z ustawień, a przy "on" i "bounded" dopasowana. */
  private width(editor: vscode.TextEditor): number {
    const config = vscode.workspace.getConfiguration("editor", editor.document);
    const column = config.get<number>("wordWrapColumn", 80);
    switch (config.get<string>("wordWrap", "off")) {
      case "off":
        return Infinity;
      case "wordWrapColumn":
        return column;
      case "bounded":
        return Math.min(this.fittedWidth, column);
      default:
        return this.fittedWidth;
    }
  }

  /** Zawijanie linii przy danej (domyślnie obecnej) szerokości i ustawieniach edytora. */
  private wrapper(editor: vscode.TextEditor, width = this.width(editor)): (text: string) => Wrap {
    const wrappingIndent = vscode.workspace.getConfiguration("editor", editor.document).get<string>("wrappingIndent", "same");
    const tabSize = tabSizeOf(editor);
    return (text) => wrapLine(text, width, tabSize, wrappingIndent);
  }

  /**
   * Szerokość, przy której zawijanie trafia w najwięcej granic z widocznych zakresów (początek pierwszego i koniec
   * ostatniego widocznego wiersza w środku linii). Bez takich granic nic się nie zawija, albo jeszcze tego nie widać.
   */
  private fit(editor: vscode.TextEditor): void {
    const boundaries: { text: string; column: number; end: boolean }[] = [];
    for (const segments of this.observations) {
      const first = segments[0];
      const last = segments[segments.length - 1];
      if (first && first.from > 0) {
        boundaries.push({ text: first.text, column: first.from, end: false });
      }
      if (last && last.to < last.text.length) {
        boundaries.push({ text: last.text, column: last.to, end: true });
      }
    }

    if (boundaries.length > 0) {
      // Szerszego okna niż 400 kolumn nikt nie ma, a dłuższe linie i tak się wtedy zawijają
      const longest = Math.min(400, Math.max(...boundaries.map((b) => b.text.length)));
      let bestMatches = 0;
      let bestWidths: number[] = [];
      for (let width = 8; width <= longest; width++) {
        const wrap = this.wrapper(editor, width);
        const matches = boundaries.filter((b) => {
          const starts = wrap(b.text).starts;
          // Koniec wiersza to początek następnego, najwyżej za spacją, która zostaje na końcu wiersza
          return b.end ? starts.some((s) => s - b.column >= 0 && s - b.column <= 1) : starts.includes(b.column);
        }).length;
        if (matches > bestMatches) {
          bestMatches = matches;
          bestWidths = [width];
        } else if (matches === bestMatches && matches > 0) {
          bestWidths.push(width);
        }
      }

      if (bestMatches > 0) {
        // Kilka szerokości daje te same zawinięcia: środkowa
        this.fittedWidth = bestWidths[Math.floor(bestWidths.length / 2)];
      }
    }

    const wrap = this.wrapper(editor);
    const counts = this.observations
      .filter((segments) => !segments[0]?.atEnd)
      .map((segments) => segments.reduce((sum, s) => sum + visibleRows(wrap(s.text), s.from, s.to), 0))
      .sort((a, b) => a - b);
    if (counts.length > 0) {
      this.viewportRows = counts[Math.floor(counts.length / 2)];
    }
  }

  private layout(editor: vscode.TextEditor, visibleRanges: readonly vscode.Range[]): Layout {
    const wrap = this.wrapper(editor);
    const document = editor.document;
    const wraps = new Map<number, Wrap>();
    const wrapOfLine = (line: number) => {
      let result = wraps.get(line);
      if (!result) {
        result = wrap(document.lineAt(line).text);
        wraps.set(line, result);
      }
      return result;
    };

    // Widoczne wiersze po kolei: linia, jej pierwszy widoczny wiersz, ile wierszy i od którego wiersza okna
    const pieces: { line: number; firstRow: number; rows: number; offset: number }[] = [];
    let total = 0;
    for (const range of visibleRanges) {
      for (let line = range.start.line; line <= range.end.line; line++) {
        const lineWrap = wrapOfLine(line);
        const from = line === range.start.line ? range.start.character : 0;
        const to = line === range.end.line ? range.end.character : document.lineAt(line).text.length;
        const firstRow = lineWrap.rowOf(from);
        const rows = visibleRows(lineWrap, from, to);
        pieces.push({ line, firstRow, rows, offset: total });
        total += rows;
      }
    }

    // Na końcu dokumentu widać mniej wierszy niż ma okno: pod ostatnią linią jest pusty obszar
    const rows = Math.max(1, total, this.viewportRows ?? 0);

    return {
      rows,
      rowOf: (position) => {
        const row = wrapOfLine(position.line).rowOf(position.character);
        const piece = pieces.find((p) => p.line === position.line && p.firstRow <= row && row < p.firstRow + p.rows);
        return piece && piece.offset + row - piece.firstRow;
      },
      lineAtRow: (row) => {
        const piece = [...pieces].reverse().find((p) => p.offset <= row) ?? pieces[0];
        if (!piece) {
          return undefined;
        }

        // Za ostatnim widocznym wierszem (pusty obszar na końcu dokumentu): koniec ostatniej linii
        const lineRows = wrapOfLine(piece.line).rows;
        return piece.line + 1 + Math.min(piece.firstRow + (row - piece.offset), lineRows) / lineRows;
      },
    };
  }
}

interface Segment {
  text: string;
  from: number;
  to: number;
  /** Z zakresu dochodzącego do końca dokumentu. */
  atEnd: boolean;
}

interface Wrap {
  /** Indeksy znaków, od których zaczynają się kolejne wiersze (pierwszy to 0). */
  starts: number[];
  rows: number;
  rowOf(character: number): number;
}

interface Layout {
  rows: number;
  rowOf(position: vscode.Position): number | undefined;
  lineAtRow(row: number): number | undefined;
}

function tabSizeOf(editor: vscode.TextEditor): number {
  const tabSize = editor.options.tabSize;
  return typeof tabSize === "number" && tabSize > 0 ? tabSize : 4;
}

// Domyślne editor.wordWrapBreakAfterCharacters / BreakBeforeCharacters, ich część ASCII
const BREAK_AFTER = new Set(" \t})]?|/&.,;");
const BREAK_BEFORE = new Set("([{+");

const single: Wrap = { starts: [0], rows: 1, rowOf: () => 0 };

/**
 * Zawijanie po słowach jak w VS Code (`wrappingStrategy: "simple"`, czcionka o stałej szerokości): wiersz kończy się
 * na ostatniej okazji do złamania przed przekroczeniem szerokości, a bez niej w środku słowa. Wiersze kontynuacji
 * mają wcięcie z `editor.wrappingIndent`. Znaki szerokie (CJK) liczone pojedynczo.
 */
function wrapLine(text: string, width: number, tabSize: number, wrappingIndent: string): Wrap {
  if (!Number.isFinite(width) || text.length <= width / 2) {
    return single;
  }

  const leading = text.length - text.trimStart().length;
  const extra = wrappingIndent === "indent" ? tabSize : wrappingIndent === "deepIndent" ? 2 * tabSize : 0;
  let continuation = wrappingIndent === "none" ? 0 : columnOf(text, leading, tabSize) + extra;
  if (continuation > width / 2) {
    continuation = 0;
  }

  const starts = [0];
  let rowStart = 0;
  let column = 0;
  let lastBreak = -1;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (i > rowStart && BREAK_BEFORE.has(char)) {
      lastBreak = i;
    }

    const next = char === "\t" ? column + tabSize - (column % tabSize) : column + 1;
    // Spacja może wystawać za krawędź, reszta łamie wiersz
    if (next > width && char !== " " && char !== "\t" && i > rowStart) {
      const at = lastBreak > rowStart ? lastBreak : i;
      starts.push(at);
      rowStart = at;
      lastBreak = -1;
      column = continuation;
      i = at - 1;
      continue;
    }

    column = next;
    if (BREAK_AFTER.has(char)) {
      lastBreak = i + 1;
    }
  }

  return {
    starts,
    rows: starts.length,
    rowOf: (character) => {
      let row = 0;
      while (row + 1 < starts.length && starts[row + 1] <= character) {
        row++;
      }
      return row;
    },
  };
}

function columnOf(text: string, character: number, tabSize: number): number {
  let column = 0;
  for (let i = 0; i < character && i < text.length; i++) {
    column += text[i] === "\t" ? tabSize - (column % tabSize) : 1;
  }
  return column;
}

/** Ile wierszy linii widać od znaku `from` do `to` (koniec wiersza to początek następnego). */
function visibleRows(wrap: Wrap, from: number, to: number): number {
  const first = wrap.rowOf(from);
  const last = to > from ? wrap.rowOf(to - 1) : first;
  return last - first + 1;
}
