// Asks the Android app's own password rule (core/PdfPassword.kt, compiled) about every code point
// and about thousands of passwords, and writes the answers as one JSON file. Run by
// tools/build-password-rule.mjs, which makes the web app's table and test fixture from it.
//
//   java -cp <this class>:<core classes>:<kotlin-stdlib> PasswordRule <out.json>

import io.github.nath_goa.usugami.core.PdfPassword;
import io.github.nath_goa.usugami.core.PdfPasswordProblem;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Random;

public class PasswordRule {
    private static final int CODE_POINTS = 0x110000;
    private static final Random random = new Random(45);
    private static final LinkedHashSet<String> passwords = new LinkedHashSet<>();

    private static final boolean[] refused = new boolean[CODE_POINTS];
    private static final boolean[] rightToLeft = new boolean[CODE_POINTS];
    private static final boolean[] leftToRight = new boolean[CODE_POINTS];
    /** The place of a combining mark in canonical order (higher sorts later); 0 for all else. */
    private static final int[] order = new int[CODE_POINTS];

    private static String answer(String password) {
        PdfPasswordProblem problem = PdfPassword.INSTANCE.problem(password);
        return problem == null ? null : problem.name().toLowerCase(java.util.Locale.ROOT);
    }

    private static String of(int... codePoints) {
        StringBuilder text = new StringBuilder();
        for (int c : codePoints) text.appendCodePoint(c);
        return text.toString();
    }

    private static void check(boolean holds, String message, int codePoint) {
        if (!holds) throw new IllegalStateException(message + " (U+" + Integer.toHexString(codePoint) + ")");
    }

    /**
     * The Unicode version of this Java, for the data file's header. Java has no call for it, so it is
     * named for the releases this has run on, and two code points confirm it.
     */
    private static String unicodeVersion() {
        int java = Runtime.version().feature();
        // U+31350 came with Unicode 15.0, U+105C0 with 16.0.
        if (java == 21 && Character.isDefined(0x31350) && !Character.isDefined(0x105C0)) return "15.0";
        throw new IllegalStateException("Java " + java + ": add its Unicode version to unicodeVersion()");
    }

    private static void classify() {
        String alef = of(0x05D0);
        for (int c = 0; c < CODE_POINTS; c++) {
            String one = of(c);
            refused[c] = "character".equals(answer(one));
            if (refused[c]) continue;
            // The web rule's NFKC answer may not depend on a browser for any single code point.
            check(Normalizer.normalize(one, Normalizer.Form.NFKC).equals(one), "accepted, yet NFKC changes it", c);
            check(Character.isDefined(c), "accepted, yet unassigned", c);
            String before = answer(one + "a");
            check(before == null || before.equals("direction"), "unexpected answer " + before, c);
            rightToLeft[c] = before != null;
            if (rightToLeft[c]) continue;
            String between = answer(alef + one + alef);
            check(between == null || between.equals("direction"), "unexpected answer " + between, c);
            leftToRight[c] = between != null;
        }
    }

    /** Whether canonical ordering leaves a then b as they are. */
    private static boolean inOrder(int a, int b) {
        String pair = of(a, b);
        return Normalizer.normalize(pair, Normalizer.Form.NFD).equals(pair);
    }

    /** Fills order[] by asking this Java's normaliser which of two marks it moves first. */
    private static void rankMarks() {
        List<Integer> marks = new ArrayList<>();
        for (int c = 0; c < CODE_POINTS; c++) {
            if (refused[c] || !Normalizer.normalize(of(c), Normalizer.Form.NFD).equals(of(c))) continue;
            // U+0334 is of the lowest combining class and U+0345 of the highest: a mark moves past one.
            if (!inOrder(c, 0x0334) || !inOrder(0x0345, c)) marks.add(c);
        }
        List<Integer> sorted = new ArrayList<>(marks);
        sorted.sort((a, b) -> !inOrder(a, b) ? 1 : !inOrder(b, a) ? -1 : 0);
        int rank = 0;
        int previous = -1;
        for (int c : sorted) {
            if (previous < 0 || !inOrder(c, previous)) rank++;
            order[c] = rank;
            previous = c;
        }
        for (int a : marks) {
            for (int b : marks) check(inOrder(a, b) == (order[a] <= order[b]), "order is not as ranked", a);
        }
    }

    /** The runs of equal, non-zero values, as [first, last, value]. */
    private static List<int[]> ranges(java.util.function.IntUnaryOperator value) {
        List<int[]> ranges = new ArrayList<>();
        for (int c = 0; c < CODE_POINTS; c++) {
            int v = value.applyAsInt(c);
            if (v == 0) continue;
            int[] last = ranges.isEmpty() ? null : ranges.get(ranges.size() - 1);
            if (last != null && last[1] == c - 1 && last[2] == v) last[1] = c;
            else ranges.add(new int[] {c, c, v});
        }
        return ranges;
    }

    // ---------- the fixture ----------

    private static void add(String password) {
        passwords.add(password);
    }

    private static int pick(int... choices) {
        return choices[random.nextInt(choices.length)];
    }

    private static int between(int first, int last) {
        return first + random.nextInt(last - first + 1);
    }

    private static String run(int first, int last, int length) {
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < length; i++) text.appendCodePoint(between(first, last));
        return text.toString();
    }

    private static String word(int script) {
        int length = between(1, 10);
        switch (script) {
            case 0: return run(0x21, 0x7E, length);
            case 1: return run(0x00C0, 0x017F, length);
            case 2: return run(0x0905, 0x0939, length);
            case 3: return run(0x0627, 0x064A, length);
            case 4: return run(0x05D0, 0x05EA, length);
            case 5: return run(0x4E00, 0x9FFF, length);
            case 6: return run(0x1F300, 0x1F64F, length);
            case 7: return run(0x0410, 0x044F, length);
            case 8: return run(0x0030, 0x0039, length);
            case 9: return run(0xAC00, 0xD7A3, length);
            default: return run(0x0E01, 0x0E30, length);
        }
    }

    private static final int SCRIPTS = 11;

    private static int[] marksOf;

    private static int mark() {
        return random.nextInt(3) == 0
            ? marksOf[random.nextInt(marksOf.length)]
            : pick(0x0300, 0x0301, 0x0302, 0x0303, 0x0307, 0x0308, 0x030A, 0x030C, 0x0316, 0x0323, 0x0327, 0x0328, 0x0338, 0x0345);
    }

    /** Sequences that NFKC may compose, reorder or change: several code points that each pass alone. */
    private static String sequence(int kind) {
        switch (kind) {
            case 0: // Latin and Greek letters with combining marks, composed and not
                return of(pick('a', 'e', 'o', 'u', 'c', 'n', 'q', 'x', 'A', 0x00E9, 0x00C5, 0x03B1, 0x03C9, 0x0438), mark());
            case 1: // two marks, in canonical order or not
                return of(pick('a', 'q', 0x00EA, 0x0915, 0x05D1, 0x0628), mark(), mark());
            case 2: { // Hangul jamo and syllables
                int leading = between(0x1100, 0x1112);
                int vowel = between(0x1161, 0x1175);
                switch (random.nextInt(7)) {
                    case 0: return of(leading, vowel);
                    case 1: return of(leading, vowel, between(0x11A8, 0x11C2));
                    case 2: return of(0xAC00 + 28 * random.nextInt(399), between(0x11A8, 0x11C2));
                    case 3: return of(0xAC01 + 28 * random.nextInt(399), between(0x11A8, 0x11C2));
                    case 4: return of(vowel, leading);
                    case 5: return of(leading, between(0x11A8, 0x11C2));
                    default: return of(between(0x1100, 0x11FF), between(0x1100, 0x11FF));
                }
            }
            case 3: // Devanagari and its neighbours with nukta, virama and vowel signs
                return random.nextInt(3) == 0
                    ? of(pick(0x09C7, 0x0B47, 0x0BC6, 0x0CC6, 0x0D46, 0x0DD9, 0x1025),
                         pick(0x09BE, 0x09D7, 0x0B3E, 0x0BBE, 0x0CC2, 0x0CD5, 0x0D3E, 0x0DCA, 0x102E))
                    : of(between(0x0915, 0x0939), pick(0x093C, 0x094D, 0x093E, 0x0902),
                         pick(0x093C, 0x094D, 0x0951, 0x0952, 0x0941));
            case 4: // Arabic with hamza, madda and vowel marks
                return of(pick(0x0627, 0x0648, 0x064A, 0x06C1, 0x06D2, 0x06D5, 0x0628, 0x0644),
                    pick(0x064B, 0x064E, 0x0650, 0x0651, 0x0652, 0x0653, 0x0654, 0x0655, 0x0670, 0x06DC),
                    pick(0x064B, 0x064E, 0x0650, 0x0651, 0x0654, 0x0655, 0x0627));
            case 5: { // compatibility characters beside combining marks
                int c = pick(0xFB01, 0xFF21, 0x00BD, 0x2160, 0x212B, 0x2126, 0xFE8D, 0x0958, 0x00B2, 0x037E, 0x1E9B, 0x0340, 0x0374);
                return random.nextBoolean() ? of(c, mark()) : of('a', mark(), c);
            }
            default: // any mark after or before any letter of a script
                return word(random.nextInt(SCRIPTS)) + of(mark()) + (random.nextBoolean() ? word(random.nextInt(SCRIPTS)) : "");
        }
    }

    private static void fixture(List<List<int[]>> tables) {
        for (String text : new String[] {
            "", "secret", "Tr0ub4dor&3", "two words", " before", "after ", "   ", " ", of(0x00E9), of('e', 0x0301),
        }) add(text);
        String arabic = of(0x0633, 0x0644, 0x0627, 0x0645);
        String alef = of(0x05D0);

        // Each code point the rule names, alone and inside words.
        int[] special = {
            0x00, 0x09, 0x0A, 0x0D, 0x1F, 0x20, 0x7F, 0x80, 0x85, 0x9F, 0xA0, 0xAD, 0x034F, 0x061C, 0x0640, 0x06DD, 0x070F,
            0x1680, 0x1806, 0x180A, 0x180B, 0x180C, 0x180D, 0x180E, 0x180F, 0x2000, 0x200B, 0x200C, 0x200D, 0x200E, 0x200F,
            0x2028, 0x2029, 0x202A, 0x202E, 0x202F, 0x205F, 0x2060, 0x2066, 0x2FEF, 0x2FF0, 0x2FFB, 0x2FFC, 0x3000, 0xD800,
            0xDBFF, 0xDC00, 0xDFFF, 0xE000, 0xF8FF, 0xFDD0, 0xFDFD, 0xFE00, 0xFE0F, 0xFE10, 0xFEFF, 0xFFFC, 0xFFFD, 0xFFFE,
            0xFFFF, 0x1D173, 0x1FFFF, 0x20000, 0xE0001, 0xE0100, 0xF0000, 0x10FFFD, 0x10FFFF,
        };
        for (int c : special) {
            String one = of(c);
            add(one);
            add("ab" + one + "cd");
            add(one + "a");
            add(arabic + one + arabic);
            add(arabic + one);
        }

        // Characters beyond U+FFFF whose low 16 bits are those of a control or a space, and others.
        int[] low = {
            0x0000, 0x0001, 0x001F, 0x0020, 0x007E, 0x007F, 0x0080, 0x00A0, 0x00A1, 0x1680, 0x2000, 0x2001, 0x200B,
            0x200C, 0x202F, 0x205F, 0x3000, 0x3001,
        };
        for (int plane : new int[] {1, 2, 3, 14, 15, 16}) {
            for (int bits : low) {
                add(of((plane << 16) | bits));
                add("x" + of((plane << 16) | bits) + "y");
            }
        }

        // The ends of every range of the tables, and their neighbours.
        for (List<int[]> table : tables) {
            for (int[] range : table) {
                add(of(range[0]));
                add(alef + of(range[1]) + alef);
                if (random.nextInt(4) == 0 && range[0] > 0) add(of(range[0] - 1) + "a");
                if (random.nextInt(4) == 0 && range[1] < CODE_POINTS - 1) add(alef + of(range[1] + 1));
            }
        }

        // Ordinary words, alone and mixed, with spaces.
        for (int i = 0; i < 1600; i++) {
            String first = word(random.nextInt(SCRIPTS));
            switch (random.nextInt(4)) {
                case 0: add(first); break;
                case 1: add(first + word(random.nextInt(SCRIPTS))); break;
                case 2: add(first + " " + word(random.nextInt(SCRIPTS))); break;
                default: add(word(random.nextInt(SCRIPTS)) + first + word(random.nextInt(SCRIPTS)));
            }
        }

        // Right-to-left words with digits, spaces, marks and left-to-right letters around them.
        for (int i = 0; i < 700; i++) {
            String inner = word(pick(3, 4, 8, 0, 6, 3, 4));
            String start = word(pick(3, 4));
            String end = word(pick(3, 4));
            switch (random.nextInt(5)) {
                case 0: add(start + inner + end); break;
                case 1: add(start + " " + inner + " " + end); break;
                case 2: add(start + inner); break;
                case 3: add(inner + end); break;
                default: add(start + of(mark()) + inner + end + (random.nextBoolean() ? of(mark()) : ""));
            }
        }

        for (int i = 0; i < 1800; i++) {
            String text = sequence(i % 7);
            add(random.nextInt(3) == 0 ? word(random.nextInt(SCRIPTS)) + text : text);
        }

        // Around 127 bytes, in characters of one to four bytes; a lone surrogate counts as one.
        int[] units = {'a', 0x00E9, 0x0915, 0x1F600, 0x0628, 0x05D0, 0xD800, 0xDC00, 0x0009};
        for (int bytes = 120; bytes <= 135; bytes++) {
            for (int unit : units) {
                int size = of(unit).getBytes(StandardCharsets.UTF_8).length;
                String full = of(unit).repeat(bytes / size);
                String rest = "a".repeat(bytes % size);
                add(full + rest);
                add(rest + full);
                add(of(unit).repeat((bytes - 1) / size) + "a".repeat((bytes - 1) % size) + " ");
            }
            add(of(0x1F600).repeat(10) + of(0x0915).repeat(10) + of(0x00E9).repeat(10) + "a".repeat(bytes - 90));
        }

        // Words of any script, run on until they are about as long as the limit or well past it.
        for (int i = 0; i < 500; i++) {
            int target = i % 2 == 0 ? between(100, 150) : between(128, 600);
            StringBuilder text = new StringBuilder();
            int script = random.nextInt(SCRIPTS);
            while (text.toString().getBytes(StandardCharsets.UTF_8).length < target) {
                text.append(word(random.nextInt(3) == 0 ? random.nextInt(SCRIPTS) : script));
            }
            add(text.toString());
        }
    }

    // ---------- output ----------

    private static void quote(StringBuilder out, String text) {
        if (text == null) {
            out.append("null");
            return;
        }
        out.append('"');
        for (char c : text.toCharArray()) {
            if (c >= 0x20 && c < 0x7F && c != '"' && c != '\\') out.append(c);
            else out.append(String.format("\\u%04x", (int) c));
        }
        out.append('"');
    }

    private static void table(StringBuilder out, String name, List<int[]> ranges) {
        out.append('"').append(name).append("\":[");
        for (int i = 0; i < ranges.size(); i++) {
            int[] r = ranges.get(i);
            if (i > 0) out.append(',');
            out.append('[').append(r[0]).append(',').append(r[1]).append(',').append(r[2]).append(']');
        }
        out.append("],");
    }

    public static void main(String[] args) throws IOException {
        String unicode = unicodeVersion();
        classify();
        rankMarks();
        List<int[]> refusedRanges = ranges(c -> refused[c] ? 1 : 0);
        List<int[]> rightRanges = ranges(c -> rightToLeft[c] ? 1 : 0);
        List<int[]> leftRanges = ranges(c -> leftToRight[c] ? 1 : 0);
        List<int[]> orderRanges = ranges(c -> order[c]);
        marksOf = java.util.stream.IntStream.range(0, CODE_POINTS).filter(c -> order[c] != 0).toArray();
        fixture(List.of(refusedRanges, rightRanges, leftRanges, orderRanges));

        StringBuilder out = new StringBuilder("{");
        out.append("\"unicode\":\"").append(unicode).append("\",\"java\":").append(Runtime.version().feature()).append(',');
        table(out, "refused", refusedRanges);
        table(out, "rightToLeft", rightRanges);
        table(out, "leftToRight", leftRanges);
        table(out, "order", orderRanges);
        out.append("\"passwords\":[");
        boolean first = true;
        for (String password : passwords) {
            if (!first) out.append(',');
            first = false;
            out.append('[');
            quote(out, password);
            out.append(',');
            quote(out, answer(password));
            out.append(']');
        }
        out.append("]}");
        Files.writeString(Path.of(args[0]), out.toString());
    }
}
