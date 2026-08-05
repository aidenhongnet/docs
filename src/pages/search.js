/**
 * Full-page search results at /search — Vertex AI Search backend.
 * Results are flat, ordered by relevance only — no product/version grouping
 * or faceting. Pagination is client-side over a single fetched batch.
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {useHistory, useLocation} from '@docusaurus/router';
import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import {
    SEARCH_PAGE_PATH,
    searchDocs,
    extractHit,
    isSafeDocLink,
    sanitizeHighlightHtml,
} from '@site/src/lib/searchClient';

const RESULTS_PER_PAGE = 25;
const FETCH_PAGE_SIZE = 100;

function parseSearchParams(search) {
    const params = new URLSearchParams(search);
    return {
        query: params.get('q') || '',
        page: Math.max(1, parseInt(params.get('page'), 10) || 1),
    };
}

function ResultCard({hit}) {
    const safe = isSafeDocLink(hit.link);
    return (
        <article className="nx-search-result">
            <Heading as="h3" className="nx-search-result__title">
                {safe ? (
                    <Link to={hit.link}>
                        <span dangerouslySetInnerHTML={{__html: sanitizeHighlightHtml(hit.title)}} />
                    </Link>
                ) : (
                    <span dangerouslySetInnerHTML={{__html: sanitizeHighlightHtml(hit.title)}} />
                )}
            </Heading>
            <div className="nx-search-result__url">{hit.link}</div>
            {hit.snippetHtml && (
                <p
                    className="nx-search-result__snippet"
                    dangerouslySetInnerHTML={{__html: sanitizeHighlightHtml(hit.snippetHtml)}}
                />
            )}
        </article>
    );
}

function Pagination({currentPage, totalPages, onGoto}) {
    if (totalPages <= 1) return null;
    return (
        <nav className="nx-search-pagination" aria-label="Search results pagination">
            <button
                type="button"
                onClick={() => onGoto(currentPage - 1)}
                disabled={currentPage <= 1}
                aria-label="Previous page"
            >
                Previous
            </button>
            <span className="nx-search-pagination__label">
                Page {currentPage} of {totalPages}
            </span>
            <button
                type="button"
                onClick={() => onGoto(currentPage + 1)}
                disabled={currentPage >= totalPages}
                aria-label="Next page"
            >
                Next
            </button>
        </nav>
    );
}

function ConfigError() {
    return (
        <Layout title="Search unavailable">
            <main className="container nx-search-page">
                <Heading as="h1" className="nx-search-page__title">Search unavailable</Heading>
                <p className="nx-search-page__status nx-search-page__status--error">
                    NETWRIX_SEARCH_API_URL / NETWRIX_SEARCH_API_KEY are not configured.
                    See <code>.env.example</code>.
                </p>
            </main>
        </Layout>
    );
}

export default function SearchPage() {
    const {siteConfig} = useDocusaurusContext();
    const {searchApiUrl, searchApiKey} = siteConfig.customFields || {};
    // Early-return before any other hooks — keeps hook order stable across renders
    // and dodges the "rendered fewer hooks than expected" trap.
    if (!searchApiUrl || !searchApiKey) return <ConfigError />;
    return <SearchPageBody apiUrl={searchApiUrl} apiKey={searchApiKey} />;
}

function SearchPageBody({apiUrl, apiKey}) {
    const location = useLocation();
    const history = useHistory();
    const {query: urlQuery, page: urlPage} = parseSearchParams(location.search);

    const [inputValue, setInputValue] = useState(urlQuery);
    const [hits, setHits] = useState([]);
    const [totalHits, setTotalHits] = useState(0);
    const [status, setStatus] = useState('idle'); // idle | loading | ok | error
    const [errorMsg, setErrorMsg] = useState('');

    const abortRef = useRef(null);

    // Sync the input with URL query when navigating (back/forward, modal link)
    useEffect(() => {
        setInputValue(urlQuery);
    }, [urlQuery]);

    // Fetch whenever the URL query changes
    useEffect(() => {
        if (abortRef.current) abortRef.current.abort();
        const trimmed = urlQuery.trim();
        setErrorMsg('');
        if (!trimmed) {
            setHits([]);
            setTotalHits(0);
            setStatus('idle');
            return undefined;
        }
        setStatus('loading');
        const controller = new AbortController();
        abortRef.current = controller;
        (async () => {
            try {
                const {results, totalSize} = await searchDocs({
                    apiUrl,
                    apiKey,
                    query: trimmed,
                    pageSize: FETCH_PAGE_SIZE,
                    signal: controller.signal,
                });
                setHits(results.map(extractHit));
                setTotalHits(totalSize);
                setStatus('ok');
            } catch (e) {
                if (e.name === 'AbortError') return;
                setStatus('error');
                setErrorMsg(String(e.message || e));
            }
        })();
        return () => controller.abort();
    }, [urlQuery, apiUrl, apiKey]);

    const totalPages = Math.max(1, Math.ceil(hits.length / RESULTS_PER_PAGE));
    const clampedPage = Math.min(urlPage, totalPages);
    const startIdx = (clampedPage - 1) * RESULTS_PER_PAGE;
    const pageHits = hits.slice(startIdx, startIdx + RESULTS_PER_PAGE);

    const pushUrl = useCallback((nextQuery, nextPage) => {
        const params = new URLSearchParams();
        if (nextQuery) params.set('q', nextQuery);
        if (nextPage > 1) params.set('page', String(nextPage));
        const s = params.toString();
        history.push(s ? `${SEARCH_PAGE_PATH}?${s}` : SEARCH_PAGE_PATH);
    }, [history]);

    const onSubmit = useCallback((e) => {
        e.preventDefault();
        pushUrl(inputValue.trim(), 1);
    }, [inputValue, pushUrl]);

    const gotoPage = useCallback((page) => {
        pushUrl(urlQuery, page);
        if (typeof window !== 'undefined') {
            window.scrollTo({top: 0, behavior: 'smooth'});
        }
    }, [urlQuery, pushUrl]);

    const pageTitle = urlQuery ? `Search results for “${urlQuery}”` : 'Search the documentation';

    return (
        <Layout title={pageTitle}>
            <Head>
                <meta name="robots" content="noindex, follow" />
            </Head>
            <main className="container nx-search-page">
                <Heading as="h1" className="nx-search-page__title">{pageTitle}</Heading>

                <form className="nx-search-page__form" onSubmit={onSubmit} role="search">
                    <input
                        type="search"
                        name="q"
                        className="nx-search-page__input"
                        placeholder="Search the Netwrix docs..."
                        value={inputValue}
                        onChange={(e) => setInputValue(e.target.value)}
                        aria-label="Search"
                        autoComplete="off"
                    />
                    <button type="submit" className="nx-search-page__submit">Search</button>
                </form>

                {status === 'loading' && (
                    <p className="nx-search-page__status">Searching…</p>
                )}
                {status === 'error' && (
                    <p className="nx-search-page__status nx-search-page__status--error">{errorMsg}</p>
                )}
                {status === 'ok' && urlQuery && hits.length === 0 && (
                    <p className="nx-search-page__status">No results for “{urlQuery}”.</p>
                )}
                {status === 'ok' && hits.length > 0 && (
                    <>
                        <p className="nx-search-page__status">
                            {totalHits > hits.length
                                ? `Showing top ${hits.length} of ${totalHits.toLocaleString()} results — refine your search to see more relevant hits.`
                                : `${hits.length} result${hits.length === 1 ? '' : 's'}.`}
                        </p>
                        <div className="nx-search-page__results">
                            {pageHits.map((h) => <ResultCard key={h.id} hit={h} />)}
                        </div>
                        <Pagination
                            currentPage={clampedPage}
                            totalPages={totalPages}
                            onGoto={gotoPage}
                        />
                    </>
                )}
            </main>
        </Layout>
    );
}
