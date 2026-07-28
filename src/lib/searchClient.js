/**
 * Vertex AI Search proxy client — single source of truth for
 * request wire format, response extraction, HTML sanitization, and link
 * safety. Both the navbar SearchBar and the /search page consume this.
 */

export const SEARCH_PAGE_PATH = '/search';

const SAFE_HOSTNAME = /(^|\.)netwrix\.com$/i;

/**
 * True for links safe to render / navigate to: same-origin relative paths
 * (single leading `/`, next char is not `/` or `\` so browsers can't
 * normalize `/\evil.com` to `//evil.com`) and absolute https URLs on
 * netwrix.com.
 */
export function isSafeDocLink(link) {
    if (!link || typeof link !== 'string') return false;
    if (/^\/[^/\\]/.test(link)) return true;
    try {
        const u = new URL(link);
        return u.protocol === 'https:' && SAFE_HOSTNAME.test(u.hostname);
    } catch {
        return false;
    }
}

const ALLOWED_HIGHLIGHT_TAGS = new Set(['b', 'strong', 'em', 'i', 'mark']);

/**
 * Defense-in-depth sanitizer for Vertex highlight snippets. Vertex returns
 * plain text with `<b>` wrapping match terms; we drop every other tag and
 * every attribute. Also escapes any stray `<` (unterminated tags) so the
 * browser's forgiving HTML parser can't complete them from surrounding DOM.
 */
export function sanitizeHighlightHtml(html) {
    const s = String(html);
    // First pass: filter well-formed tags via the allowlist (attributes stripped).
    const filtered = s.replace(/<[^>]*>/g, (raw) => {
        const match = raw.match(/^<\s*(\/?)\s*([a-zA-Z][\w-]*)/);
        if (!match) return '';
        const tag = match[2].toLowerCase();
        return ALLOWED_HIGHLIGHT_TAGS.has(tag) ? `<${match[1]}${tag}>` : '';
    });
    // Second pass: any `<` still present is unmatched (unterminated tag or a
    // stray literal). Escape it so it renders as text, not markup.
    return filtered.replace(/</g, (ch, i, str) => {
        // Preserve the allowlisted tags we just emitted (they're all well-formed
        // like `<b>` or `</mark>`, so the next chars will be an allowed tag).
        const rest = str.slice(i);
        return /^<\/?(?:b|strong|em|i|mark)>/.test(rest) ? ch : '&lt;';
    });
}

/**
 * Extract the fields we care about from a raw Vertex search hit.
 * Isolates every consumer from Vertex response shape changes.
 */
export function extractHit(result) {
    const d = (result?.document?.derivedStructData) || {};
    const rawLink = (d.link || '').trim();
    return {
        id: result?.id || result?.document?.id || rawLink || Math.random().toString(36).slice(2),
        title: d.title || d.htmlTitle || rawLink || '(untitled)',
        link: rawLink,
        snippetHtml: (d.snippets && d.snippets[0] && d.snippets[0].snippet) || '',
    };
}

/**
 * Call the Vertex proxy /search endpoint. Callers pass their own AbortSignal
 * so they can cancel on unmount / new keystroke.
 */
export async function searchDocs({apiUrl, apiKey, query, pageSize = 10, signal}) {
    const base = apiUrl.replace(/\/$/, '');
    const res = await fetch(`${base}/search`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-API-Key': apiKey,
        },
        body: JSON.stringify({query, pageSize}),
        signal,
    });
    if (!res.ok) {
        throw new Error(`Search API returned ${res.status}`);
    }
    const data = await res.json();
    return {
        results: data.results || [],
        totalSize: Number(data.totalSize) || (data.results || []).length,
    };
}
