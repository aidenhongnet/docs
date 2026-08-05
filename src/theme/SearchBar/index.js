/**
 * Netwrix docs SearchBar — Vertex AI Search backend, search-as-you-type modal.
 * Fuzzy matching is server-side via Vertex's spellCorrectionSpec. Results are
 * flat, ordered by relevance — no grouping or product-scoped ranking.
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {useHistory} from '@docusaurus/router';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';
import {
    SEARCH_PAGE_PATH,
    searchDocs,
    extractHit,
    isSafeDocLink,
    sanitizeHighlightHtml,
} from '@site/src/lib/searchClient';
import './styles.css';

const DEBOUNCE_MS = 220;
const MODAL_RESULTS = 8;
const LISTBOX_ID = 'netwrix-search-listbox';
const hitId = (i) => `netwrix-search-hit-${i}`;

const FOCUSABLE_SEL =
    'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isEditableTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function usePlatformShortcutLabel() {
    const [isMac, setIsMac] = useState(false);
    useEffect(() => {
        if (!ExecutionEnvironment.canUseDOM) return;
        const platform =
            navigator.userAgentData?.platform ||
            navigator.platform ||
            '';
        setIsMac(/mac/i.test(platform));
    }, []);
    return isMac ? '⌘' : 'Ctrl';
}

function SearchIcon({className, size = 20}) {
    return (
        <svg
            className={className}
            width={size}
            height={size}
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <circle cx="9" cy="9" r="5" />
            <path d="M13 13l4 4" />
        </svg>
    );
}

function CloseIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true">
            <path
                fill="currentColor"
                d="M10 8.586L2.929 1.515 1.515 2.929 8.586 10l-7.071 7.071 1.414 1.414L10 11.414l7.071 7.071 1.414-1.414L11.414 10l7.071-7.071-1.414-1.414L10 8.586z"
            />
        </svg>
    );
}

function TriggerButton({isOpen, onClick, buttonRef}) {
    const modKey = usePlatformShortcutLabel();
    return (
        <button
            ref={buttonRef}
            type="button"
            className="netwrix-search-trigger"
            aria-label="Search"
            aria-haspopup="dialog"
            aria-expanded={isOpen}
            onClick={onClick}
        >
            <SearchIcon className="netwrix-search-trigger__icon" size={16} />
            <span className="netwrix-search-trigger__label">Search</span>
            <span className="netwrix-search-trigger__keys" aria-hidden="true">
                <kbd>{modKey}</kbd>
                <kbd>K</kbd>
            </span>
        </button>
    );
}

function ResultRow({hit, active, index, onNavigate}) {
    const ref = useRef(null);
    useEffect(() => {
        if (active && ref.current) {
            ref.current.scrollIntoView({block: 'nearest'});
        }
    }, [active]);

    const safe = isSafeDocLink(hit.link);

    const onClick = useCallback(
        (e) => {
            if (!safe) {
                // Never navigate to unsafe links, even on modifier / middle-click.
                e.preventDefault();
                return;
            }
            // Let the browser handle modified clicks (open in new tab, etc.)
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onNavigate(hit.link);
        },
        [safe, hit.link, onNavigate],
    );

    return (
        <li
            id={hitId(index)}
            role="option"
            aria-selected={active}
            className={`netwrix-search-hit${active ? ' netwrix-search-hit--active' : ''}`}
        >
            <a
                ref={ref}
                // Only expose the raw link as an href when it's safe to navigate
                // to; otherwise "#" so middle-click, ctrl-click, drag, right-click
                // "copy link", etc. can't smuggle the URL past the click guard.
                href={safe ? hit.link : '#'}
                rel={safe ? 'noopener' : undefined}
                className="netwrix-search-hit__link"
                onClick={onClick}
                tabIndex={-1}
            >
                <div
                    className="netwrix-search-hit__title"
                    dangerouslySetInnerHTML={{__html: sanitizeHighlightHtml(hit.title)}}
                />
                <div className="netwrix-search-hit__url">{hit.link}</div>
                {hit.snippetHtml && (
                    <div
                        className="netwrix-search-hit__snippet"
                        dangerouslySetInnerHTML={{__html: sanitizeHighlightHtml(hit.snippetHtml)}}
                    />
                )}
            </a>
        </li>
    );
}

function SearchModal({apiUrl, apiKey, onClose}) {
    const history = useHistory();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState([]);
    const [status, setStatus] = useState('idle'); // idle | loading | ok | error
    const [errorMsg, setErrorMsg] = useState('');
    // Keyboard cursor only. Mouse hover must NOT write here: a pointer resting
    // over a result would hijack Enter, which means "see all results" whenever
    // nothing is keyboard-selected. Hover styling is CSS `:hover` in styles.css.
    const [activeIndex, setActiveIndex] = useState(-1);

    const inputRef = useRef(null);
    const containerRef = useRef(null);
    const abortRef = useRef(null);

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    // Lock body scroll while open, compensating for the scrollbar so page
    // content doesn't shift horizontally.
    useEffect(() => {
        const scrollbarW = window.innerWidth - document.documentElement.clientWidth;
        const prevOverflow = document.body.style.overflow;
        const prevPadRight = document.body.style.paddingRight;
        document.body.style.overflow = 'hidden';
        if (scrollbarW > 0) document.body.style.paddingRight = `${scrollbarW}px`;
        return () => {
            document.body.style.overflow = prevOverflow;
            document.body.style.paddingRight = prevPadRight;
        };
    }, []);

    // Debounced fetch with abort on new keystroke / unmount.
    useEffect(() => {
        if (abortRef.current) abortRef.current.abort();
        const trimmed = query.trim();
        setErrorMsg('');
        // Any edit invalidates the cursor: it indexes into `results`, which is
        // about to be replaced. Leaving it set lets Enter open a hit from the
        // previous query during the debounce/fetch window, or after a failure.
        setActiveIndex(-1);
        if (!trimmed) {
            setResults([]);
            setStatus('idle');
            return undefined;
        }
        setStatus('loading');
        const controller = new AbortController();
        abortRef.current = controller;
        const timer = setTimeout(async () => {
            try {
                const {results: hits} = await searchDocs({
                    apiUrl,
                    apiKey,
                    query: trimmed,
                    pageSize: MODAL_RESULTS,
                    signal: controller.signal,
                });
                setResults(hits.map(extractHit));
                setStatus('ok');
            } catch (e) {
                if (e.name === 'AbortError') return;
                // Drop the previous query's hits: listing them under an error
                // banner presents a failed search as if it had succeeded.
                setResults([]);
                setStatus('error');
                setErrorMsg(String(e.message || e));
            }
        }, DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [query, apiUrl, apiKey]);

    const openResult = useCallback(
        (link) => {
            if (!isSafeDocLink(link)) return; // block javascript:, cross-domain, etc.
            onClose();
            const path = link.startsWith('/')
                ? link
                : link.replace(/^https?:\/\/[^/]+/i, '') || '/';
            if (
                /^https?:\/\//i.test(link) &&
                !link.startsWith(window.location.origin)
            ) {
                window.location.href = link;
            } else {
                history.push(path);
            }
        },
        [history, onClose],
    );

    const seeAllResults = useCallback(() => {
        const trimmed = query.trim();
        if (!trimmed) return;
        onClose();
        history.push(`${SEARCH_PAGE_PATH}?q=${encodeURIComponent(trimmed)}`);
    }, [history, onClose, query]);

    // Global keydown while the modal is open. Handles Escape / arrows / Enter /
    // Tab. Arrow + Enter navigation is scoped to the search input so that
    // pressing them on Close or "See all" activates those buttons instead.
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
                return;
            }
            const inputFocused = document.activeElement === inputRef.current;
            // `isComposing` guards IME input: the Enter that commits a CJK
            // candidate belongs to the IME, not to this handler.
            if (e.key === 'Enter' && inputFocused && !e.isComposing) {
                e.preventDefault();
                if (activeIndex >= 0 && results[activeIndex]) {
                    openResult(results[activeIndex].link);
                } else if (query.trim()) {
                    seeAllResults();
                }
                return;
            }
            if (e.key === 'ArrowDown' && inputFocused && results.length) {
                e.preventDefault();
                setActiveIndex((i) => (i + 1) % results.length);
                return;
            }
            if (e.key === 'ArrowUp' && inputFocused && results.length) {
                e.preventDefault();
                setActiveIndex((i) => (i - 1 + results.length) % results.length);
                return;
            }
            if (e.key === 'Tab') {
                const focusables = Array.from(container.querySelectorAll(FOCUSABLE_SEL))
                    .filter((el) => !el.hasAttribute('disabled') && el.tabIndex !== -1);
                if (!focusables.length) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                // If focus escaped the modal container entirely, pull it back
                // rather than let Tab wander off into the page underneath.
                if (!container.contains(document.activeElement)) {
                    e.preventDefault();
                    first.focus();
                    return;
                }
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [activeIndex, results, query, onClose, openResult, seeAllResults]);

    const liveMessage =
        status === 'loading' ? 'Searching' :
        status === 'error' ? `Search error: ${errorMsg}` :
        status === 'ok' && results.length === 0 && query.trim() ? `No results for ${query.trim()}` :
        status === 'ok' && results.length > 0 ? `${results.length} results` :
        '';

    return (
        <div className="netwrix-search-modal" role="dialog" aria-modal="true" aria-label="Search the Netwrix docs">
            <div className="netwrix-search-modal__backdrop" aria-hidden="true" onClick={onClose} />
            <div className="netwrix-search-modal__container" ref={containerRef}>
                <div className="netwrix-search-modal__header">
                    <SearchIcon className="netwrix-search-modal__icon" size={20} />
                    <input
                        ref={inputRef}
                        type="search"
                        role="combobox"
                        // aria-controls references the listbox only when it exists,
                        // to avoid dangling id references in the AT tree.
                        aria-controls={results.length > 0 ? LISTBOX_ID : undefined}
                        aria-expanded={results.length > 0}
                        aria-autocomplete="list"
                        aria-activedescendant={activeIndex >= 0 ? hitId(activeIndex) : undefined}
                        className="netwrix-search-modal__input"
                        placeholder="Search the Netwrix docs..."
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        aria-label="Search"
                    />
                    <button
                        type="button"
                        className="netwrix-search-modal__close"
                        onClick={onClose}
                        aria-label="Close search"
                    >
                        <CloseIcon />
                    </button>
                </div>
                <div className="netwrix-search-modal__body">
                    {status === 'idle' && !query && (
                        <div className="netwrix-search-modal__empty">Type to search — results order themselves by relevance.</div>
                    )}
                    {status === 'loading' && (
                        <div className="netwrix-search-modal__empty">Searching…</div>
                    )}
                    {status === 'error' && (
                        <div className="netwrix-search-modal__empty netwrix-search-modal__empty--error">
                            Search error: {errorMsg}
                        </div>
                    )}
                    {status === 'ok' && results.length === 0 && query && (
                        <div className="netwrix-search-modal__empty">No results for “{query}”.</div>
                    )}
                    {results.length > 0 && (
                        <ol
                            id={LISTBOX_ID}
                            role="listbox"
                            aria-label="Search results"
                            className="netwrix-search-modal__results"
                        >
                            {results.map((r, i) => (
                                <ResultRow
                                    key={r.id}
                                    hit={r}
                                    active={i === activeIndex}
                                    index={i}
                                    onNavigate={openResult}
                                />
                            ))}
                        </ol>
                    )}
                </div>
                {query.trim() && (
                    <button
                        type="button"
                        className="netwrix-search-modal__footer"
                        onClick={seeAllResults}
                    >
                        See all results for “{query.trim()}”
                    </button>
                )}
                <span
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                    className="netwrix-search-modal__sr-live"
                >
                    {liveMessage}
                </span>
            </div>
        </div>
    );
}

export default function SearchBar() {
    const {siteConfig} = useDocusaurusContext();
    const {searchApiUrl, searchApiKey} = siteConfig.customFields || {};
    const [isOpen, setIsOpen] = useState(false);
    const triggerRef = useRef(null);

    const open = useCallback(() => setIsOpen(true), []);
    const close = useCallback(() => {
        setIsOpen(false);
        // Restore focus to the trigger after React unmounts the modal.
        // Falls back gracefully if the trigger has been unmounted (e.g., route change).
        if (!ExecutionEnvironment.canUseDOM) return;
        requestAnimationFrame(() => {
            const t = triggerRef.current;
            if (t && t.isConnected) t.focus();
        });
    }, []);

    // Global open shortcuts. Only bound when the modal is closed.
    useEffect(() => {
        if (!ExecutionEnvironment.canUseDOM || isOpen) return undefined;
        const onKeyDown = (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                open();
            } else if (e.key === '/' && !isEditableTarget(e.target)) {
                e.preventDefault();
                open();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [isOpen, open]);

    // Misconfiguration is a build-time concern — surface it as a console error
    // once, and don't render the trigger. Users shouldn't see a broken UI;
    // developers should see the reason.
    if (!searchApiUrl || !searchApiKey) {
        if (ExecutionEnvironment.canUseDOM) {
            // eslint-disable-next-line no-console
            console.error(
                '[SearchBar] NETWRIX_SEARCH_API_URL / NETWRIX_SEARCH_API_KEY not set — search disabled.',
            );
        }
        return null;
    }

    return (
        <>
            <TriggerButton isOpen={isOpen} onClick={open} buttonRef={triggerRef} />
            {isOpen && ExecutionEnvironment.canUseDOM &&
                createPortal(
                    <SearchModal apiUrl={searchApiUrl} apiKey={searchApiKey} onClose={close} />,
                    document.body,
                )}
        </>
    );
}
