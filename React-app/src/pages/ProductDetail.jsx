import React, { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { database, ref, get } from '../firebase/config';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import Navbar from '../component/Navbar';
import ProductCard from '../component/ProductCard';
import '../assets/css/productdetail.css';

// ─── Eco Rating Helper ─────────────────────────────────────────────────────────
const getEcoInfo = (score) => {
    const n = parseFloat(score) || 0;
    if (n >= 9) return { color: '#0CAF78', bg: '#E9F5EE', border: '#0CAF7840', label: 'Excellent Sustainability', icon: 'fa-seedling' };
    if (n >= 7) return { color: '#059669', bg: '#F0FDF4', border: '#05966940', label: 'High Eco Impact', icon: 'fa-leaf' };
    if (n >= 5) return { color: '#D97706', bg: '#FFFBEB', border: '#D9770640', label: 'Sustainable Choice', icon: 'fa-recycle' };
    return { color: '#EF4444', bg: '#FEF2F2', border: '#EF444440', label: 'Basic Eco Standard', icon: 'fa-info-circle' };
};

// ─── Accordion Row ─────────────────────────────────────────────────────────────
const AccordionItem = ({ icon, title, children, defaultOpen = false }) => {
    const [open, setOpen] = useState(defaultOpen);

    return (
        <div className="pd-accordion-item">
            <button
                type="button"
                className="pd-accordion-trigger"
                onClick={() => setOpen(o => !o)}
                aria-expanded={open}
            >
                <span className="pd-accordion-title">
                    <i className={`fas ${icon}`} aria-hidden="true"></i>
                    {title}
                </span>
                <i className={`fas fa-chevron-down pd-accordion-chevron ${open ? 'open' : ''}`} aria-hidden="true"></i>
            </button>
            {open && (
                <div className="pd-accordion-body">
                    {children}
                </div>
            )}
        </div>
    );
};

// ─── Product Spec Table ────────────────────────────────────────────────────────
const SpecTable = ({ rows }) => (
    <div className="pd-spec-table">
        {rows.map(([key, val]) => (
            <div key={key} className="pd-spec-row">
                <span className="pd-spec-key">{key}</span>
                <span className="pd-spec-val">{val}</span>
            </div>
        ))}
    </div>
);

// ─── Main Component ────────────────────────────────────────────────────────────
const ProductDetail = () => {
    const { id } = useParams();
    const navigate = useNavigate();

    const { addToCart } = useCart();
    const { toggleWishlist, isInWishlist } = useWishlist();

    const [product, setProduct] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [addedToCart, setAddedToCart] = useState(false);
    const [toastMessage, setToastMessage] = useState('');
    const [similarProducts, setSimilarProducts] = useState([]);
    const [similarLoading, setSimilarLoading] = useState(false);
    const [imgError, setImgError] = useState(false);

    const inWishlist = product ? isInWishlist(product.id) : false;

    // ── Toast helper ───────────────────────────────────────────────────────────
    const showToast = useCallback((msg) => {
        setToastMessage(msg);
        setTimeout(() => setToastMessage(''), 2400);
    }, []);

    // ── Fetch product ──────────────────────────────────────────────────────────
    useEffect(() => {
        const fetchProduct = async () => {
            try {
                setLoading(true);
                setError(null);
                setImgError(false);

                const snap = await get(ref(database, `products/${id}`));

                if (snap.exists()) {
                    const d = snap.val();
                    setProduct({
                        id,
                        ...d,
                        displayName: d.productName || d.name || 'Eco Product',
                        displayPrice: d.price || '0.00',
                        displayCategory: d.category || 'Environmental',
                        displayEcoRating: d.ecoRating || '8',
                        displayImage:
                            d.productImage || d.imageURL || d.imageUrl || d.image ||
                            '/asset/green.jpg',
                    });
                } else {
                    setError('Product not found');
                }
            } catch (err) {
                console.error('Error fetching product:', err);
                setError('Failed to load product details');
            } finally {
                setLoading(false);
            }
        };

        fetchProduct();
        window.scrollTo(0, 0);
    }, [id]);

    // ── Fetch similar products ─────────────────────────────────────────────────
    useEffect(() => {
        if (!product) return;

        const fetchSimilar = async () => {
            setSimilarLoading(true);
            try {
                const snap = await get(ref(database, 'products'));
                if (!snap.exists()) return;

                const allData = snap.val();
                const currentEco = parseFloat(product.displayEcoRating) || 8;
                const currentCat = (product.displayCategory || '').toLowerCase();

                const similar = Object.keys(allData)
                    .filter(key => key !== id)
                    .map(key => {
                        const d = allData[key];
                        return {
                            id: key,
                            ...d,
                            displayName: d.productName || d.name || 'Eco Product',
                            displayPrice: d.price || '0',
                            displayCategory: d.category || 'Environmental',
                            displayEcoRating: d.ecoRating || '8',
                        };
                    })
                    .filter(p => {
                        const sameCategory = (p.displayCategory || '').toLowerCase() === currentCat;
                        const ecoScore = parseFloat(p.displayEcoRating) || 0;
                        const nearEco = Math.abs(ecoScore - currentEco) <= 2;
                        return sameCategory || nearEco;
                    })
                    .slice(0, 8);

                setSimilarProducts(similar);
            } catch (err) {
                console.error('Similar products fetch error:', err);
            } finally {
                setSimilarLoading(false);
            }
        };

        fetchSimilar();
    }, [product, id]);

    // ── Handlers ───────────────────────────────────────────────────────────────
    const handleAddToCart = () => {
        addToCart(product);
        setAddedToCart(true);
        showToast(`✅ "${product.displayName}" added to cart!`);
        setTimeout(() => setAddedToCart(false), 2000);
    };

    const handleWishlist = () => {
        toggleWishlist(product.id);
        showToast(inWishlist ? '💔 Removed from wishlist' : '❤️ Added to wishlist!');
    };

    // ── Loading State ──────────────────────────────────────────────────────────
    if (loading) {
        return (
            <div className="product-detail-page">
                <Navbar />
                <div className="pd-loading-wrapper">
                    <div className="pd-spinner" aria-hidden="true"></div>
                    <p>Loading sustainable goodness…</p>
                </div>
            </div>
        );
    }

    // ── Error State ────────────────────────────────────────────────────────────
    if (error || !product) {
        return (
            <div className="product-detail-page">
                <Navbar />
                <div className="pd-error-wrapper">
                    <div className="pd-error-card">
                        <span className="pd-error-icon" aria-hidden="true">😕</span>
                        <h2>{error || 'Product Not Found'}</h2>
                        <p>The product you're looking for might have been removed or is temporarily unavailable.</p>
                        <button
                            type="button"
                            className="pd-back-mkt-btn"
                            onClick={() => navigate('/customer')}
                        >
                            <i className="fas fa-arrow-left" aria-hidden="true"></i>
                            Back to Marketplace
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const eco = getEcoInfo(product.displayEcoRating);

    // ── Build specification rows from whatever data exists ─────────────────────
    const specRows = [
        product.displayCategory && ['Category', product.displayCategory],
        product.displayEcoRating && ['Eco Score', `${product.displayEcoRating} / 10`],
        product.brand && ['Brand', product.brand],
        product.model && ['Model', product.model],
        product.material && ['Material', product.material],
        product.weight && ['Weight', product.weight],
        product.dimensions && ['Dimensions', product.dimensions],
        product.warranty && ['Warranty', product.warranty],
        product.origin && ['Origin', product.origin],
        product.sku && ['SKU', product.sku],
    ].filter(Boolean);

    return (
        <div className="product-detail-page">
            <Navbar />

            {/* Toast Notification */}
            {toastMessage && (
                <div className="pd-toast" role="alert" aria-live="polite">
                    {toastMessage}
                </div>
            )}

            <main className="pd-container pd-fade-in">
                {/* ── Breadcrumbs & Back Bar ───────────────────────────────── */}
                <div className="pd-breadcrumbs-bar">
                    <nav aria-label="Breadcrumb">
                        <ol className="pd-breadcrumb-trail">
                            <li>
                                <button type="button" className="pd-breadcrumb-link" onClick={() => navigate('/')}>
                                    Home
                                </button>
                            </li>
                            <li>
                                <button type="button" className="pd-breadcrumb-link" onClick={() => navigate('/customer')}>
                                    Marketplace
                                </button>
                            </li>
                            <li>
                                <button
                                    type="button"
                                    className="pd-breadcrumb-link"
                                    onClick={() => navigate(`/customer?category=${encodeURIComponent(product.displayCategory)}`)}
                                >
                                    {product.displayCategory}
                                </button>
                            </li>
                            <li>
                                <span className="pd-breadcrumb-current" title={product.displayName}>
                                    {product.displayName}
                                </span>
                            </li>
                        </ol>
                    </nav>

                    <button
                        type="button"
                        className="pd-back-btn"
                        onClick={() => navigate(-1)}
                        aria-label="Go back to previous page"
                    >
                        <i className="fas fa-arrow-left" aria-hidden="true"></i>
                        Back to Results
                    </button>
                </div>

                {/* ── Main Product Grid ────────────────────────────────────── */}
                <div className="pd-product-grid">
                    {/* LEFT: Gallery */}
                    <section className="pd-gallery" aria-label="Product images">
                        <div className="pd-main-image-wrap">
                            {imgError ? (
                                <div className="pd-image-placeholder">
                                    <i className="fas fa-image" aria-hidden="true"></i>
                                    <span>Image Unavailable</span>
                                </div>
                            ) : (
                                <img
                                    src={product.displayImage}
                                    alt={product.displayName}
                                    className="pd-main-image"
                                    onError={() => setImgError(true)}
                                />
                            )}

                            {/* Eco Score Badge */}
                            <div
                                className="pd-eco-badge-overlay"
                                style={{ background: eco.bg, color: eco.color }}
                                aria-label={`Eco Score: ${product.displayEcoRating} out of 10 — ${eco.label}`}
                            >
                                <i className={`fas ${eco.icon}`} aria-hidden="true"></i>
                                <span>{product.displayEcoRating}/10 · {eco.label}</span>
                            </div>
                        </div>
                    </section>

                    {/* RIGHT: Product Info Panel */}
                    <section className="pd-info-panel" aria-label="Product information">
                        {/* Category & Availability */}
                        <div className="pd-info-top-row">
                            <span className="pd-category-badge">
                                <i className="fas fa-tag" aria-hidden="true"></i>
                                {product.displayCategory}
                            </span>
                            <span className="pd-availability-tag in-stock" aria-label="Product is in stock">
                                <span className="pd-pulse-dot" aria-hidden="true"></span>
                                In Stock
                            </span>
                        </div>

                        {/* Product Title */}
                        <h1 className="pd-product-title">{product.displayName}</h1>

                        {/* Price */}
                        <div className="pd-price-block">
                            <div className="pd-price-main">
                                <span className="pd-price-currency" aria-hidden="true">$</span>
                                <span className="pd-price-amount">{product.displayPrice}</span>
                            </div>
                            <span className="pd-price-note">
                                Excl. applicable taxes &amp; shipping
                            </span>
                        </div>

                        {/* Eco / Sustainability Card */}
                        <div className="pd-eco-section">
                            <div
                                className="pd-eco-card"
                                style={{ background: eco.bg, borderColor: eco.border }}
                            >
                                <div className="pd-eco-card-header">
                                    <div className="pd-eco-label-group">
                                        <i className={`fas ${eco.icon}`} style={{ color: eco.color }} aria-hidden="true"></i>
                                        <span className="pd-eco-label-text" style={{ color: eco.color }}>
                                            {eco.label}
                                        </span>
                                    </div>
                                    <div
                                        className="pd-eco-score-pill"
                                        style={{ background: 'rgba(255,255,255,.65)', color: eco.color }}
                                        aria-label={`Eco score ${product.displayEcoRating} out of 10`}
                                    >
                                        <span className="pd-score-num">{product.displayEcoRating}</span>
                                        <span className="pd-score-denom">/10</span>
                                    </div>
                                </div>

                                <p className="pd-eco-description">
                                    {product.sustainability ||
                                        product.ecoDescription ||
                                        'This product has been verified to meet TerraMart sustainability standards — including low-impact manufacturing, circular material sourcing, and reduced carbon footprint.'}
                                </p>

                                {/* Only render eco attribute chips if the data actually exists */}
                                {(product.material || product.certifications || product.carbonImpact) && (
                                    <div className="pd-eco-attrs">
                                        {product.material && (
                                            <span className="pd-eco-attr-chip" style={{ color: eco.color }}>
                                                <i className="fas fa-layer-group" aria-hidden="true"></i>
                                                {product.material}
                                            </span>
                                        )}
                                        {product.certifications && (
                                            <span className="pd-eco-attr-chip" style={{ color: eco.color }}>
                                                <i className="fas fa-certificate" aria-hidden="true"></i>
                                                {product.certifications}
                                            </span>
                                        )}
                                        {product.carbonImpact && (
                                            <span className="pd-eco-attr-chip" style={{ color: eco.color }}>
                                                <i className="fas fa-cloud" aria-hidden="true"></i>
                                                {product.carbonImpact}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Product Description */}
                        <div className="pd-description-block">
                            <p className="pd-block-heading">
                                <i className="fas fa-align-left" aria-hidden="true"></i>
                                Product Description
                            </p>
                            <p className="pd-description-text">
                                {product.description ||
                                    'No detailed description is available for this product yet. Like all products in the TerraMart marketplace, it has been vetted for environmental impact and sustainability standards.'}
                            </p>
                        </div>

                        {/* Purchase Actions */}
                        <div className="pd-purchase-section">
                            <div className="pd-action-row">
                                <button
                                    type="button"
                                    className={`pd-add-to-cart-btn ${addedToCart ? 'added' : ''}`}
                                    onClick={handleAddToCart}
                                    disabled={addedToCart}
                                    aria-label={addedToCart ? 'Product added to cart' : `Add ${product.displayName} to cart`}
                                >
                                    <i
                                        className={`fas ${addedToCart ? 'fa-check' : 'fa-shopping-cart'}`}
                                        aria-hidden="true"
                                    ></i>
                                    <span>{addedToCart ? 'Added to Cart!' : 'Add to Cart'}</span>
                                </button>

                                <button
                                    type="button"
                                    className={`pd-wishlist-btn ${inWishlist ? 'active' : ''}`}
                                    title={inWishlist ? 'Remove from Wishlist' : 'Add to Wishlist'}
                                    onClick={handleWishlist}
                                    aria-label={inWishlist ? `Remove ${product.displayName} from wishlist` : `Add ${product.displayName} to wishlist`}
                                    aria-pressed={inWishlist}
                                >
                                    <i className={inWishlist ? 'fas fa-heart' : 'far fa-heart'} aria-hidden="true"></i>
                                </button>
                            </div>
                        </div>

                        {/* Product Highlights / Benefits */}
                        <div className="pd-highlights-grid">
                            <div className="pd-highlight-cell">
                                <div className="pd-highlight-icon" aria-hidden="true">
                                    <i className="fas fa-truck-fast"></i>
                                </div>
                                <div className="pd-highlight-text">
                                    <strong>Carbon-Neutral Shipping</strong>
                                    <span>CO₂ offset for every delivery</span>
                                </div>
                            </div>

                            <div className="pd-highlight-cell">
                                <div className="pd-highlight-icon" aria-hidden="true">
                                    <i className="fas fa-rotate-left"></i>
                                </div>
                                <div className="pd-highlight-text">
                                    <strong>Eco-Friendly Returns</strong>
                                    <span>Circular return handling</span>
                                </div>
                            </div>

                            <div className="pd-highlight-cell">
                                <div className="pd-highlight-icon" aria-hidden="true">
                                    <i className="fas fa-shield-halved"></i>
                                </div>
                                <div className="pd-highlight-text">
                                    <strong>Verified Eco Rating</strong>
                                    <span>Independently assessed products</span>
                                </div>
                            </div>

                            <div className="pd-highlight-cell">
                                <div className="pd-highlight-icon" aria-hidden="true">
                                    <i className="fas fa-lock"></i>
                                </div>
                                <div className="pd-highlight-text">
                                    <strong>Secure Checkout</strong>
                                    <span>Encrypted payment processing</span>
                                </div>
                            </div>
                        </div>
                    </section>
                </div>

                {/* ── Specifications & Additional Info Section ─────────────── */}
                {(product.description || specRows.length > 0 || product.sustainability) && (
                    <div className="pd-specs-section">
                        <div className="pd-specs-header">
                            <div className="pd-specs-header-icon" aria-hidden="true">
                                <i className="fas fa-list-ul"></i>
                            </div>
                            <h2>Product Information</h2>
                        </div>

                        <div className="pd-specs-body">
                            {/* Product Description accordion — always shown */}
                            <AccordionItem
                                icon="fa-align-left"
                                title="Full Product Description"
                                defaultOpen={true}
                            >
                                <p>{product.description ||
                                    'No detailed description is available for this product yet. Like all products in the TerraMart marketplace, it has been vetted for environmental impact and sustainability standards.'}</p>
                            </AccordionItem>

                            {/* Technical Specifications — only if spec rows exist */}
                            {specRows.length > 0 && (
                                <AccordionItem icon="fa-microchip" title="Technical Specifications" defaultOpen={false}>
                                    <SpecTable rows={specRows} />
                                </AccordionItem>
                            )}

                            {/* Sustainability Details — only if sustainability data exists */}
                            {(product.sustainability || product.ecoDescription || product.carbonImpact || product.material || product.certifications) && (
                                <AccordionItem icon="fa-leaf" title="Sustainability Details" defaultOpen={false}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        {product.sustainability && <p>{product.sustainability}</p>}
                                        {product.ecoDescription && <p>{product.ecoDescription}</p>}

                                        {(product.material || product.certifications || product.carbonImpact) && (
                                            <SpecTable rows={[
                                                product.material && ['Material', product.material],
                                                product.certifications && ['Certifications', product.certifications],
                                                product.carbonImpact && ['Carbon Impact', product.carbonImpact],
                                            ].filter(Boolean)} />
                                        )}
                                    </div>
                                </AccordionItem>
                            )}

                            {/* Shipping & Returns */}
                            <AccordionItem icon="fa-truck-fast" title="Shipping & Returns" defaultOpen={false}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                    <p>All orders include carbon-neutral delivery. Exact shipping timelines and fees are calculated during checkout based on your location.</p>
                                    <p>Returns are handled through our circular economy program, minimising waste and environmental impact.</p>
                                </div>
                            </AccordionItem>
                        </div>
                    </div>
                )}

                {/* ── Similar Eco-Products Section ─────────────────────────── */}
                {(similarProducts.length > 0 || similarLoading) && (
                    <div className="pd-similar-section">
                        <div className="pd-similar-header">
                            <div className="pd-similar-header-left">
                                <h2 className="pd-similar-title">
                                    <i className="fas fa-leaf" aria-hidden="true"></i>
                                    Similar Eco-Products
                                </h2>
                                <p className="pd-similar-subtitle">
                                    More in {product.displayCategory} or with comparable sustainability ratings
                                </p>
                            </div>
                            <button
                                type="button"
                                className="pd-similar-view-all"
                                onClick={() => navigate('/customer')}
                                aria-label="View all products in marketplace"
                            >
                                View All
                                <i className="fas fa-arrow-right" aria-hidden="true"></i>
                            </button>
                        </div>

                        {similarLoading ? (
                            <div className="pd-similar-loading" aria-label="Loading similar products">
                                <div className="pd-similar-spinner" aria-hidden="true"></div>
                                <span>Finding similar products…</span>
                            </div>
                        ) : (
                            <div className="pd-similar-grid">
                                {similarProducts.map(p => (
                                    <ProductCard key={p.id} product={p} />
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </main>
        </div>
    );
};

export default ProductDetail;
