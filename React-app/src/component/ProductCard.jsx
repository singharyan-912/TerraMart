import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import '../assets/css/marketplace.css';

// Wraps matching search text in a <mark> with the search-highlight CSS class
const highlightText = (text, query) => {
    if (!query || !text) return text;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'gi');
    const parts = String(text).split(regex);
    return parts.map((part, i) =>
        regex.test(part)
            ? <mark key={i} className="search-highlight">{part}</mark>
            : part
    );
};

const ProductCard = ({ product, searchQuery = '' }) => {
    const navigate = useNavigate();
    const { addToCart } = useCart();
    const { toggleWishlist, isInWishlist } = useWishlist();
    const [addedToCart, setAddedToCart] = useState(false);

    const inWishlist = isInWishlist(product.id);

    const getEcoInfo = (score) => {
        const num = parseFloat(score) || 0;
        if (num >= 9) return { color: '#0CAF78', bg: '#E9F5EE', label: 'Excellent Eco Score' };
        if (num >= 7) return { color: '#059669', bg: '#F0FDF4', label: 'Very Good Eco Score' };
        if (num >= 5) return { color: '#D97706', bg: '#FFFBEB', label: 'Good Eco Score' };
        return { color: '#EF4444', bg: '#FEF2F2', label: 'Moderate Eco Score' };
    };

    const eco = getEcoInfo(product.displayEcoRating);
    const displayImage = product.productImage || product.imageURL || product.imageUrl || product.image
        || '/asset/green.jpg';

    const handleCardClick = () => {
        navigate(`/product/${product.id}`);
    };

    const handleAddToCart = (e) => {
        e.stopPropagation();
        addToCart(product);
        setAddedToCart(true);
        setTimeout(() => setAddedToCart(false), 1800);
    };

    const handleWishlist = (e) => {
        e.stopPropagation();
        toggleWishlist(product.id);
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            if (e.target.tagName !== 'BUTTON') {
                e.preventDefault();
                handleCardClick();
            }
        }
    };

    return (
        <article
            className="modern-eco-card"
            onClick={handleCardClick}
            onKeyDown={handleKeyDown}
            tabIndex={0}
            role="button"
            aria-label={`View details for ${product.displayName}`}
        >
            {/* Media Area */}
            <div className="card-media">
                <img
                    src={displayImage}
                    alt={product.displayName}
                    className="card-img"
                    loading="lazy"
                    onError={(e) => {
                        e.target.onerror = null;
                        e.target.src = '/asset/green.jpg';
                    }}
                />

                {/* Eco Score Badge */}
                <div className="card-badges">
                    <div className="eco-badge" style={{ backgroundColor: eco.bg, color: eco.color }}>
                        <i className="fas fa-leaf" aria-hidden="true"></i>
                        <span>{product.displayEcoRating}/10</span>
                    </div>
                </div>

                {/* Wishlist Button */}
                <button
                    type="button"
                    className={`wishlist-trigger ${inWishlist ? 'active' : ''}`}
                    onClick={handleWishlist}
                    aria-label={inWishlist ? `Remove ${product.displayName} from Wishlist` : `Add ${product.displayName} to Wishlist`}
                    title={inWishlist ? 'Remove from Wishlist' : 'Add to Wishlist'}
                >
                    <i className={inWishlist ? 'fas fa-heart' : 'far fa-heart'} aria-hidden="true"></i>
                </button>
            </div>

            {/* Card Body */}
            <div className="card-details">
                <div className="details-header">
                    <span className="cat-pill">{product.displayCategory}</span>
                    <span className="eco-label" style={{ color: eco.color }}>
                        {eco.label}
                    </span>
                </div>

                <h3 className="product-name" title={product.displayName}>
                    {highlightText(product.displayName, searchQuery)}
                </h3>

                <p className="product-snippet">
                    {product.description || 'Verified sustainable technology engineered for optimal efficiency and minimal environmental footprint.'}
                </p>

                {/* Card Footer */}
                <div className="card-footer">
                    <div className="price-display">
                        <span className="currency">$</span>
                        <span className="value">{product.displayPrice}</span>
                    </div>

                    <button
                        type="button"
                        className={`cart-btn ${addedToCart ? 'cart-btn--added' : ''}`}
                        title={addedToCart ? 'Added to Cart' : 'Add to Cart'}
                        onClick={handleAddToCart}
                        aria-label={addedToCart ? 'Item added to your cart' : `Add ${product.displayName} to cart`}
                    >
                        <i className={addedToCart ? 'fas fa-check' : 'fas fa-shopping-cart'} aria-hidden="true"></i>
                        <span>{addedToCart ? 'Added!' : 'Add'}</span>
                    </button>
                </div>
            </div>
        </article>
    );
};

export default ProductCard;
