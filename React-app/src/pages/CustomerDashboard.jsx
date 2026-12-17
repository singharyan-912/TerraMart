import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { database, ref, get } from '../firebase/config';
import Navbar from '../component/Navbar';
import ProductCard from '../component/ProductCard';
import Footer from '../component/Footer';
import '../assets/css/marketplace.css';

// ── Trending suggestions shown when the search bar is focused but empty ───────
const TRENDING_TERMS = [
    { label: '☀️ Solar Charger', query: 'Solar Charger' },
    { label: '🎋 Bamboo Products', query: 'Bamboo' },
    { label: '⚡ EV Accessories', query: 'EV' },
    { label: '💧 Water Purifier', query: 'Purifier' },
    { label: '🌬️ Wind Energy', query: 'Wind' },
    { label: '♻️ Recycled Tech', query: 'Recycled' },
];

// ── Skeleton card matching ProductCard dimensions for loading/debounce ─────────
const SkeletonCard = () => (
    <div className="skeleton-card" aria-hidden="true">
        <div className="skel-img skel-pulse" />
        <div className="skel-body">
            <div className="skel-line skel-pulse" style={{ width: '50%', height: 12 }} />
            <div className="skel-line skel-pulse" style={{ width: '90%', height: 18, marginTop: 10 }} />
            <div className="skel-line skel-pulse" style={{ width: '75%', height: 12, marginTop: 10 }} />
            <div className="skel-line skel-pulse" style={{ width: '60%', height: 12, marginTop: 8 }} />
            <div className="skel-footer">
                <div className="skel-line skel-pulse" style={{ width: '32%', height: 24 }} />
                <div className="skel-line skel-pulse" style={{ width: '30%', height: 36, borderRadius: 8 }} />
            </div>
        </div>
    </div>
);

const CustomerDashboard = () => {
    const [products, setProducts] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    // searchInput  → what the user has typed right now (instant)
    // searchQuery  → committed query used for filtering (after debounce)
    const [searchInput, setSearchInput] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [isSearching, setIsSearching] = useState(false); // skeleton debounce window
    const [showSuggestions, setShowSuggestions] = useState(false);

    const [selectedCategory, setSelectedCategory] = useState('All');
    const [minEcoScore, setMinEcoScore] = useState(0);
    const [maxPrice, setMaxPrice] = useState(20000);
    const [sortBy, setSortBy] = useState('newest');

    // Mobile/Tablet Filter Drawer State
    const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false);

    const location = useLocation();
    const debounceRef = useRef(null);
    const searchBoxRef = useRef(null);

    // ── Pre-fill search & category from URL query parameters ────────────────
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const urlQuery = params.get('q');
        const urlCategory = params.get('category') || params.get('cat');

        if (urlQuery) {
            setSearchInput(urlQuery);
            setSearchQuery(urlQuery);
            setShowSuggestions(false);
        }
        if (urlCategory) {
            setSelectedCategory(urlCategory);
        }
    }, [location.search]);

    // ── Fetch approved public products once on mount ─────────────────────────
    useEffect(() => {
        const fetchData = async () => {
            try {
                setLoading(true);
                setError(null);

                const productsRef = ref(database, 'public_products');
                const productsSnap = await get(productsRef);

                if (productsSnap.exists()) {
                    const data = productsSnap.val();
                    const productList = Object.keys(data)
                        .map(key => {
                            const p = data[key];
                            return {
                                id: key,
                                ...p,
                                displayName: p.productName || p.name || 'Eco Product',
                                displayPrice: p.price || '0.00',
                                displayCategory: p.category || 'Environmental',
                                displayEcoRating: p.ecoRating || '8',
                            };
                        })
                        .filter(p => p.status === 'approved');
                    setProducts(productList);
                } else {
                    setProducts([]);
                }
            } catch (err) {
                console.error('Error fetching dashboard data:', err);
                setError('Failed to load products. Please try refreshing.');
            } finally {
                setLoading(false);
            }
        };

        fetchData();
        window.scrollTo(0, 0);
    }, []);

    // ── Debounced search input handler ───────────────────────────────────────
    const handleSearchChange = useCallback((e) => {
        const val = e.target.value;
        setSearchInput(val);
        setShowSuggestions(false);

        if (debounceRef.current) clearTimeout(debounceRef.current);

        if (val.trim()) {
            setIsSearching(true);
            debounceRef.current = setTimeout(() => {
                setSearchQuery(val.trim());
                setIsSearching(false);
            }, 350);
        } else {
            setIsSearching(false);
            setSearchQuery('');
        }
    }, []);

    // Apply a trending suggestion immediately
    const applyTrending = useCallback((term) => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        setSearchInput(term);
        setSearchQuery(term);
        setIsSearching(false);
        setShowSuggestions(false);
    }, []);

    // Full clear
    const clearSearch = useCallback(() => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        setSearchInput('');
        setSearchQuery('');
        setIsSearching(false);
        setShowSuggestions(false);
    }, []);

    // Close suggestions on outside click
    useEffect(() => {
        const handler = (e) => {
            if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
                setShowSuggestions(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    // Prevent body scrolling when mobile drawer is open
    useEffect(() => {
        if (isMobileFiltersOpen) {
            document.body.style.overflow = 'hidden';
        } else {
            document.body.style.overflow = '';
        }
        return () => {
            document.body.style.overflow = '';
        };
    }, [isMobileFiltersOpen]);

    // ── Dynamic categories & counts ──────────────────────────────────────────
    const { categories, categoryCounts } = useMemo(() => {
        const counts = { All: products.length };
        products.forEach(p => {
            const cat = p.displayCategory || 'Environmental';
            counts[cat] = (counts[cat] || 0) + 1;
        });
        const cats = ['All', ...Object.keys(counts).filter(k => k !== 'All')];
        return { categories: cats, categoryCounts: counts };
    }, [products]);

    // ── Filtered + sorted products (Fuzzy Token Search) ──────────────────────
    const filteredProducts = useMemo(() => {
        const q = searchQuery.toLowerCase().trim();
        const tokens = q.split(/\s+/).filter(t => t.length > 0);

        let result = products.filter(p => {
            const matchesCategory = selectedCategory === 'All' || p.displayCategory === selectedCategory;

            // If no search query, match all that fit other filters
            if (!q) {
                return matchesCategory &&
                    (parseFloat(p.displayEcoRating) || 0) >= minEcoScore &&
                    (parseFloat(p.displayPrice) || 0) <= maxPrice;
            }

            // Tokenized match: every token in search query must appear somewhere in name, category, or description
            const searchSource = `${p.displayName} ${p.displayCategory} ${p.description || ''}`.toLowerCase();
            const matchesSearch = tokens.every(token => searchSource.includes(token));

            const eco = parseFloat(p.displayEcoRating) || 0;
            const price = parseFloat(p.displayPrice) || 0;

            return matchesCategory && matchesSearch && eco >= minEcoScore && price <= maxPrice;
        });

        if (sortBy === 'price-asc') {
            result.sort((a, b) => (parseFloat(a.displayPrice) || 0) - (parseFloat(b.displayPrice) || 0));
        } else if (sortBy === 'price-desc') {
            result.sort((a, b) => (parseFloat(b.displayPrice) || 0) - (parseFloat(a.displayPrice) || 0));
        } else if (sortBy === 'eco-desc') {
            result.sort((a, b) => (parseFloat(b.displayEcoRating) || 0) - (parseFloat(a.displayEcoRating) || 0));
        } else {
            // Newest arrivals
            result.sort((a, b) => {
                const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                return dateB - dateA;
            });
        }

        return result;
    }, [products, selectedCategory, searchQuery, minEcoScore, maxPrice, sortBy]);

    // Count of active filters
    const activeFiltersCount = useMemo(() => {
        let count = 0;
        if (selectedCategory !== 'All') count++;
        if (minEcoScore > 0) count++;
        if (maxPrice < 20000) count++;
        if (sortBy !== 'newest') count++;
        return count;
    }, [selectedCategory, minEcoScore, maxPrice, sortBy]);

    // Reset all filters helper
    const handleResetAllFilters = useCallback(() => {
        clearSearch();
        setSelectedCategory('All');
        setMinEcoScore(0);
        setMaxPrice(20000);
        setSortBy('newest');
    }, [clearSearch]);

    // Render filter controls for reuse in desktop sidebar and mobile drawer
    const renderFilterControls = (isDrawer = false) => (
        <>
            {/* Eco Rating */}
            <div className="tm-filter-group">
                <div className="tm-filter-label">
                    <span>Eco Rating Score</span>
                    <i className="fas fa-leaf" style={{ color: 'var(--tm-action-green)' }} aria-hidden="true"></i>
                </div>
                <div className="tm-rating-list">
                    {[
                        { score: 9, label: '9.0+ Excellent', badgeClass: 'excellent', text: '9.0+' },
                        { score: 8, label: '8.0+ Great', badgeClass: 'great', text: '8.0+' },
                        { score: 7, label: '7.0+ Good', badgeClass: 'good', text: '7.0+' },
                        { score: 0, label: 'Any Rating', badgeClass: 'any', text: 'All' },
                    ].map(opt => (
                        <label
                            key={opt.score}
                            className={`tm-rating-option ${minEcoScore === opt.score ? 'active' : ''}`}
                        >
                            <div className="tm-rating-left">
                                <input
                                    type="radio"
                                    name={isDrawer ? "drawer-eco" : "sidebar-eco"}
                                    checked={minEcoScore === opt.score}
                                    onChange={() => setMinEcoScore(opt.score)}
                                    className="tm-rating-radio"
                                />
                                <span className="tm-rating-text">{opt.label}</span>
                            </div>
                            <span className={`tm-rating-badge ${opt.badgeClass}`}>{opt.text}</span>
                        </label>
                    ))}
                </div>
            </div>

            {/* Price Slider */}
            <div className="tm-filter-group">
                <div className="tm-filter-label">
                    <span>Max Budget</span>
                    <i className="fas fa-dollar-sign" style={{ color: 'var(--tm-action-green)' }} aria-hidden="true"></i>
                </div>
                <div className="tm-price-box">
                    <div className="tm-price-display-bubble">
                        <span className="tm-price-val-label">Up to</span>
                        <span className="tm-price-val-amount">${maxPrice.toLocaleString()}</span>
                    </div>
                    <input
                        type="range"
                        className="tm-range-slider"
                        min="0"
                        max="20000"
                        step="100"
                        value={maxPrice}
                        onChange={(e) => setMaxPrice(parseInt(e.target.value))}
                        aria-label="Filter products by maximum price"
                    />
                    <div className="tm-price-limits">
                        <span>$0</span>
                        <span>$10,000</span>
                        <span>$20,000+</span>
                    </div>
                </div>
            </div>

            {/* Sort Options */}
            <div className="tm-filter-group">
                <div className="tm-filter-label">
                    <span>Sort By</span>
                    <i className="fas fa-arrow-down-short-wide" style={{ color: 'var(--tm-action-green)' }} aria-hidden="true"></i>
                </div>
                <div className="tm-sort-list">
                    {[
                        { id: 'newest', label: 'Newest Arrivals', icon: 'fas fa-sparkles' },
                        { id: 'price-asc', label: 'Price: Low to High', icon: 'fas fa-arrow-trend-up' },
                        { id: 'price-desc', label: 'Price: High to Low', icon: 'fas fa-arrow-trend-down' },
                        { id: 'eco-desc', label: 'Highest Eco Rating', icon: 'fas fa-seedling' },
                    ].map(sortOpt => (
                        <button
                            key={sortOpt.id}
                            type="button"
                            className={`tm-sort-btn ${sortBy === sortOpt.id ? 'active' : ''}`}
                            onClick={() => setSortBy(sortOpt.id)}
                        >
                            <i className={sortOpt.icon} aria-hidden="true"></i>
                            <span>{sortOpt.label}</span>
                        </button>
                    ))}
                </div>
            </div>
        </>
    );

    return (
        <div className="tm-marketplace-wrapper">
            <Navbar />

            <main className="tm-marketplace-main">
                {/* 1. Header / Hero Section */}
                <section className="tm-market-hero">
                    <div className="tm-market-hero-content">
                        <div className="tm-market-badge">
                            <i className="fas fa-leaf" aria-hidden="true"></i>
                            <span>Verified Sustainable Marketplace</span>
                        </div>
                        <h1 className="tm-market-title">
                            Find the best <span className="tm-highlight">Green Technology</span>
                        </h1>
                        <p className="tm-market-subtitle">
                            Explore certified clean hardware, renewable energy systems, and eco-conscious circular innovations with verified environmental metrics.
                        </p>
                        <div className="tm-market-trust-row">
                            <div className="tm-market-trust-pill">
                                <i className="fas fa-shield-halved" aria-hidden="true"></i>
                                <span>Verified Eco-Score</span>
                            </div>
                            <div className="tm-market-trust-pill">
                                <i className="fas fa-bolt" aria-hidden="true"></i>
                                <span>Clean Energy Tech</span>
                            </div>
                            <div className="tm-market-trust-pill">
                                <i className="fas fa-recycle" aria-hidden="true"></i>
                                <span>Circular Hardware</span>
                            </div>
                            <div className="tm-market-trust-pill">
                                <i className="fas fa-truck-fast" aria-hidden="true"></i>
                                <span>Carbon-Neutral Dispatch</span>
                            </div>
                        </div>
                    </div>
                </section>

                {/* 2. Search & Category Discovery Shelf */}
                <section className="tm-search-shelf">
                    {/* Big Search Input */}
                    <div className="tm-search-bar-wrap" ref={searchBoxRef}>
                        <div className="tm-search-input-box">
                            <span className="tm-search-icon-lead" aria-hidden="true">
                                {isSearching ? (
                                    <i className="fas fa-circle-notch fa-spin" style={{ color: 'var(--tm-action-green)' }}></i>
                                ) : (
                                    <i className="fas fa-magnifying-glass"></i>
                                )}
                            </span>
                            <input
                                id="marketplace-search"
                                type="text"
                                className="tm-search-input"
                                placeholder="What sustainable tech or clean hardware are you looking for?"
                                value={searchInput}
                                onChange={handleSearchChange}
                                onFocus={() => { if (!searchInput) setShowSuggestions(true); }}
                                autoComplete="off"
                                aria-label="Search sustainable products"
                            />
                            {searchInput && (
                                <button
                                    type="button"
                                    className="tm-search-clear-btn"
                                    onClick={clearSearch}
                                    title="Clear search query"
                                    aria-label="Clear search"
                                >
                                    <i className="fas fa-xmark"></i>
                                </button>
                            )}
                        </div>

                        {/* Trending Suggestions Dropdown */}
                        {showSuggestions && (
                            <div className="tm-suggestions-dropdown" role="region" aria-label="Trending search suggestions">
                                <div className="tm-sugg-header">
                                    <i className="fas fa-fire-flame-curved" style={{ color: '#F59E0B' }}></i>
                                    <span>Trending Eco-Tech Searches</span>
                                </div>
                                <div className="tm-sugg-grid">
                                    {TRENDING_TERMS.map((t) => (
                                        <button
                                            key={t.query}
                                            type="button"
                                            className="tm-sugg-item"
                                            onMouseDown={(e) => { e.preventDefault(); applyTrending(t.query); }}
                                        >
                                            <span>{t.label}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Category Tabs Scroller */}
                    <div className="tm-category-bar">
                        <div className="tm-category-scroller" role="tablist" aria-label="Product categories">
                            {categories.map(cat => (
                                <button
                                    key={cat}
                                    type="button"
                                    role="tab"
                                    aria-selected={selectedCategory === cat}
                                    className={`tm-cat-chip ${selectedCategory === cat ? 'active' : ''}`}
                                    onClick={() => setSelectedCategory(cat)}
                                >
                                    <span>{cat}</span>
                                    {categoryCounts[cat] !== undefined && (
                                        <span className="tm-cat-count">{categoryCounts[cat]}</span>
                                    )}
                                </button>
                            ))}
                        </div>
                    </div>
                </section>

                {/* 3. Results Meta & Mobile Filter Trigger Bar */}
                <div className="tm-results-meta">
                    <div className="tm-results-count">
                        {!loading && !error && !isSearching && (
                            <span>
                                Showing <strong>{filteredProducts.length}</strong> verified sustainable product{filteredProducts.length !== 1 ? 's' : ''}
                            </span>
                        )}
                    </div>

                    <div className="tm-active-filter-pills">
                        {/* Search Pill */}
                        {searchQuery && (
                            <span className="tm-filter-tag">
                                <span>Search: "{searchQuery}"</span>
                                <button type="button" onClick={clearSearch} title="Clear search query" aria-label="Clear search query">
                                    <i className="fas fa-xmark"></i>
                                </button>
                            </span>
                        )}

                        {/* Category Pill */}
                        {selectedCategory !== 'All' && (
                            <span className="tm-filter-tag">
                                <span>Category: {selectedCategory}</span>
                                <button type="button" onClick={() => setSelectedCategory('All')} title="Reset category" aria-label="Reset category">
                                    <i className="fas fa-xmark"></i>
                                </button>
                            </span>
                        )}

                        {/* Eco Rating Pill */}
                        {minEcoScore > 0 && (
                            <span className="tm-filter-tag">
                                <span>Eco: {minEcoScore}.0+</span>
                                <button type="button" onClick={() => setMinEcoScore(0)} title="Reset eco score filter" aria-label="Reset eco score filter">
                                    <i className="fas fa-xmark"></i>
                                </button>
                            </span>
                        )}

                        {/* Price Pill */}
                        {maxPrice < 20000 && (
                            <span className="tm-filter-tag">
                                <span>Under ${maxPrice.toLocaleString()}</span>
                                <button type="button" onClick={() => setMaxPrice(20000)} title="Reset price filter" aria-label="Reset price filter">
                                    <i className="fas fa-xmark"></i>
                                </button>
                            </span>
                        )}

                        {/* Sort Pill */}
                        {sortBy !== 'newest' && (
                            <span className="tm-filter-tag">
                                <span>
                                    Sort: {sortBy === 'price-asc' ? 'Price Low-High' : sortBy === 'price-desc' ? 'Price High-Low' : 'Highest Eco'}
                                </span>
                                <button type="button" onClick={() => setSortBy('newest')} title="Reset sort" aria-label="Reset sort">
                                    <i className="fas fa-xmark"></i>
                                </button>
                            </span>
                        )}

                        {/* Mobile Filter & Sort Drawer Trigger Button */}
                        <button
                            type="button"
                            className="tm-mobile-filter-trigger"
                            onClick={() => setIsMobileFiltersOpen(true)}
                            aria-label={`Open filter panel, ${activeFiltersCount} filters active`}
                        >
                            <i className="fas fa-sliders" aria-hidden="true"></i>
                            <span>Filters & Sort</span>
                            {activeFiltersCount > 0 && (
                                <span className="tm-mobile-filter-badge">{activeFiltersCount}</span>
                            )}
                        </button>
                    </div>
                </div>

                {/* 4. Two-Column Marketplace Content Layout */}
                <div className="tm-market-layout">
                    {/* Desktop Sidebar */}
                    <aside className="tm-filter-sidebar tm-desktop-sidebar" aria-label="Product filters">
                        <div className="tm-sidebar-head">
                            <h3>
                                <i className="fas fa-filter" aria-hidden="true"></i>
                                <span>Filters & Sort</span>
                            </h3>
                            {activeFiltersCount > 0 && (
                                <button
                                    type="button"
                                    onClick={handleResetAllFilters}
                                    className="tm-sidebar-clear-btn"
                                    title="Reset all filters"
                                >
                                    Clear All ({activeFiltersCount})
                                </button>
                            )}
                        </div>

                        {renderFilterControls(false)}
                    </aside>

                    {/* Main Content Area */}
                    <div className="tm-market-content-area">
                        {loading ? (
                            /* Skeletons on initial load */
                            <div className="products-grid-modern">
                                {Array.from({ length: 6 }).map((_, i) => <SkeletonCard key={i} />)}
                            </div>
                        ) : error ? (
                            /* Error state */
                            <div className="error-state">
                                <div className="error-icon" aria-hidden="true">⚠️</div>
                                <h3>Unable to Load Products</h3>
                                <p>{error}</p>
                                <button type="button" className="retry-btn" onClick={() => window.location.reload()}>
                                    <i className="fas fa-rotate-right" style={{ marginRight: 8 }}></i>
                                    Retry Connection
                                </button>
                            </div>
                        ) : isSearching ? (
                            /* Skeletons during debounce */
                            <div className="products-grid-modern">
                                {Array.from({ length: 6 }).map((_, i) => <SkeletonCard key={i} />)}
                            </div>
                        ) : filteredProducts.length > 0 ? (
                            /* Product Grid */
                            <div className="products-grid-modern">
                                {filteredProducts.map(product => (
                                    <ProductCard
                                        key={product.id}
                                        product={product}
                                        searchQuery={searchQuery}
                                    />
                                ))}
                            </div>
                        ) : (
                            /* Empty State */
                            <div className="eco-empty-state">
                                <div className="eco-empty-art" aria-hidden="true">
                                    <div className="eco-empty-orb" />
                                    <div className="eco-empty-ring" />
                                    <div className="eco-empty-icon">🌿</div>
                                </div>
                                <h3 className="eco-empty-title">No Eco-Tech Found</h3>
                                <p className="eco-empty-sub">
                                    {searchQuery
                                        ? <>The sustainable catalog has no results matching <strong>"{searchQuery}"</strong>. Try broadening your keywords or browse popular trending searches below.</>
                                        : 'No products match your selected eco-rating, budget, or category filter combination.'}
                                </p>
                                {searchQuery && (
                                    <div className="eco-empty-suggest">
                                        {TRENDING_TERMS.slice(0, 4).map(t => (
                                            <button
                                                key={t.query}
                                                type="button"
                                                className="eco-sugg-pill"
                                                onClick={() => applyTrending(t.query)}
                                            >
                                                {t.label}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <button
                                    type="button"
                                    className="retry-btn"
                                    onClick={handleResetAllFilters}
                                >
                                    Reset All Filters
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </main>

            {/* Mobile & Tablet Filter Drawer */}
            <div
                className={`tm-mobile-drawer-overlay ${isMobileFiltersOpen ? 'active' : ''}`}
                onClick={() => setIsMobileFiltersOpen(false)}
                aria-hidden={!isMobileFiltersOpen}
            />
            <div
                className={`tm-mobile-filter-drawer ${isMobileFiltersOpen ? 'active' : ''}`}
                role="dialog"
                aria-modal="true"
                aria-label="Filter products panel"
            >
                <div className="tm-drawer-header">
                    <h3>
                        <i className="fas fa-sliders" aria-hidden="true"></i>
                        <span>Filters & Sorting</span>
                    </h3>
                    <button
                        type="button"
                        className="tm-drawer-close-btn"
                        onClick={() => setIsMobileFiltersOpen(false)}
                        aria-label="Close filter panel"
                    >
                        <i className="fas fa-xmark"></i>
                    </button>
                </div>
                <div className="tm-drawer-body">
                    {renderFilterControls(true)}
                </div>
                <div className="tm-drawer-footer">
                    <button
                        type="button"
                        className="tm-btn-clear"
                        onClick={handleResetAllFilters}
                    >
                        Reset All
                    </button>
                    <button
                        type="button"
                        className="tm-btn-apply"
                        onClick={() => setIsMobileFiltersOpen(false)}
                    >
                        Show {filteredProducts.length} Results
                    </button>
                </div>
            </div>

            {/* Footer */}
            <Footer />
        </div>
    );
};

export default CustomerDashboard;
