import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { resolveHomePathForUser } from '../utils/accessControl';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';

const Navbar = () => {
    const { currentUser, userRole, vendorStatus, accountStatus, logout } = useAuth();
    const { getCartCount } = useCart();
    const { getWishlistCount } = useWishlist();
    const cartCount = getCartCount();
    const wishlistCount = getWishlistCount();

    const [isScrolled, setIsScrolled] = useState(false);
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const [isProfileOpen, setIsProfileOpen] = useState(false);
    const [navSearch, setNavSearch] = useState('');
    const navigate = useNavigate();
    const location = useLocation();

    // Scroll listener for glassmorphism elevation
    useEffect(() => {
        const handleScroll = () => {
            setIsScrolled(window.scrollY > 15);
        };
        window.addEventListener('scroll', handleScroll, { passive: true });
        return () => window.removeEventListener('scroll', handleScroll);
    }, []);

    // Reset open menus when route changes (React recommended render-phase adjustment)
    const [prevPath, setPrevPath] = useState(location.pathname);
    if (prevPath !== location.pathname) {
        setPrevPath(location.pathname);
        setIsMenuOpen(false);
        setIsProfileOpen(false);
    }

    const handleLogout = async () => {
        try {
            await logout();
            navigate('/login');
        } catch (error) {
            console.error("Logout failed:", error);
        }
    };

    const handleNavSearch = (e) => {
        if (e.key === 'Enter' && navSearch.trim()) {
            navigate(`/customer?q=${encodeURIComponent(navSearch.trim())}`);
            setNavSearch('');
            setIsMenuOpen(false);
        }
    };

    const executeSearch = () => {
        if (navSearch.trim()) {
            navigate(`/customer?q=${encodeURIComponent(navSearch.trim())}`);
            setNavSearch('');
            setIsMenuOpen(false);
        }
    };

    const navLinks = [
        { name: 'Home', path: '/' },
        { name: 'Marketplace', path: '/customer' },
        { name: 'Categories', path: '/#categories' },
        { name: 'About', path: '/#about' },
    ];

    // Role-specific dashboard route
    const getDashboardPath = () => {
        if (!currentUser) return '/login';
        return resolveHomePathForUser(userRole, vendorStatus, accountStatus);
    };

    return (
        <nav className={`tm-navbar ${isScrolled ? 'tm-navbar-scrolled' : ''}`}>
            <div className="container tm-nav-container">
                {/* Brand Logo */}
                <Link to="/" className="tm-brand-logo" aria-label="TerraMart Home">
                    <span className="tm-brand-icon">
                        <i className="fas fa-leaf"></i>
                    </span>
                    <span className="tm-brand-text">Terra<span className="tm-accent">Mart</span></span>
                </Link>

                {/* Desktop Navigation Links */}
                <ul className="tm-nav-links">
                    {navLinks.map((link) => {
                        const isActive = link.path === '/' 
                            ? location.pathname === '/' 
                            : location.pathname + location.hash === link.path;
                        return (
                            <li key={link.name}>
                                {link.path.startsWith('/#') ? (
                                    <a href={link.path} className={`tm-nav-link ${isActive ? 'active' : ''}`}>
                                        {link.name}
                                    </a>
                                ) : (
                                    <Link to={link.path} className={`tm-nav-link ${isActive ? 'active' : ''}`}>
                                        {link.name}
                                    </Link>
                                )}
                            </li>
                        );
                    })}
                </ul>

                {/* Right Controls: Search, Badges, Auth */}
                <div className="tm-nav-actions">
                    {/* Search Bar */}
                    <div className="tm-nav-search-wrap">
                        <button 
                            type="button" 
                            onClick={executeSearch} 
                            className="tm-search-btn-icon" 
                            aria-label="Search"
                        >
                            <i className="fas fa-magnifying-glass"></i>
                        </button>
                        <input 
                            type="text" 
                            placeholder="Search sustainable tech..." 
                            value={navSearch}
                            onChange={(e) => setNavSearch(e.target.value)}
                            onKeyDown={handleNavSearch}
                            className="tm-nav-search-input"
                            aria-label="Search eco-friendly products"
                        />
                    </div>

                    {/* Cart & Wishlist for All Shoppers (Active counts for Customers/Guests) */}
                    {(!currentUser || userRole === 'customer') && (
                        <div className="tm-nav-icon-group">
                            <button
                                type="button"
                                className="tm-nav-icon-btn"
                                title="Wishlist"
                                onClick={() => navigate('/wishlist')}
                                aria-label={`Go to Wishlist with ${wishlistCount} items`}
                            >
                                <i className="far fa-heart"></i>
                                {wishlistCount > 0 && <span className="tm-badge tm-badge-wishlist">{wishlistCount}</span>}
                            </button>
                            <button
                                type="button"
                                className="tm-nav-icon-btn"
                                title="Cart"
                                onClick={() => navigate('/cart')}
                                aria-label={`Go to Cart with ${cartCount} items`}
                            >
                                <i className="fas fa-shopping-cart"></i>
                                {cartCount > 0 && <span className="tm-badge tm-badge-cart">{cartCount}</span>}
                            </button>
                        </div>
                    )}

                    {/* Authentication Section */}
                    <div className="tm-auth-section">
                        {currentUser ? (
                            <div className="tm-profile-wrapper">
                                <button 
                                    type="button" 
                                    className="tm-profile-trigger" 
                                    onClick={() => setIsProfileOpen(!isProfileOpen)}
                                    aria-expanded={isProfileOpen}
                                    aria-label="User Account Menu"
                                >
                                    <div className="tm-avatar-circle">
                                        {currentUser.email ? currentUser.email.charAt(0).toUpperCase() : 'U'}
                                    </div>
                                    <span className="tm-user-role-tag">{userRole || 'Member'}</span>
                                    <i className={`fas fa-chevron-down tm-chevron-icon ${isProfileOpen ? 'rotate' : ''}`}></i>
                                </button>
                                
                                {isProfileOpen && (
                                    <div className="tm-profile-dropdown" role="menu">
                                        <div className="tm-dropdown-header">
                                            <p className="tm-dropdown-name">{currentUser.displayName || currentUser.email.split('@')[0]}</p>
                                            <p className="tm-dropdown-email">{currentUser.email}</p>
                                        </div>
                                        <div className="tm-dropdown-divider"></div>
                                        <Link to={getDashboardPath()} className="tm-dropdown-item" role="menuitem">
                                            <i className="fas fa-chart-line"></i>
                                            <span>Dashboard</span>
                                        </Link>
                                        {userRole === 'vendor' && vendorStatus === 'approved' && (
                                            <Link to="/vendor/add-product" className="tm-dropdown-item" role="menuitem">
                                                <i className="fas fa-plus-circle"></i>
                                                <span>Add Product</span>
                                            </Link>
                                        )}
                                        {userRole === 'customer' && (
                                            <>
                                                <Link to="/customer/orders" className="tm-dropdown-item" role="menuitem">
                                                    <i className="fas fa-box-open"></i>
                                                    <span>My Orders</span>
                                                </Link>
                                                <Link to="/customer/profile" className="tm-dropdown-item" role="menuitem">
                                                    <i className="fas fa-user"></i>
                                                    <span>My Profile</span>
                                                </Link>
                                                <Link to="/wishlist" className="tm-dropdown-item" role="menuitem">
                                                    <i className="far fa-heart"></i>
                                                    <span>My Wishlist ({wishlistCount})</span>
                                                </Link>
                                                <Link to="/cart" className="tm-dropdown-item" role="menuitem">
                                                    <i className="fas fa-shopping-bag"></i>
                                                    <span>My Cart ({cartCount})</span>
                                                </Link>
                                            </>
                                        )}
                                        <div className="tm-dropdown-divider"></div>
                                        <button 
                                            type="button" 
                                            onClick={handleLogout} 
                                            className="tm-dropdown-item tm-logout-btn" 
                                            role="menuitem"
                                        >
                                            <i className="fas fa-arrow-right-from-bracket"></i>
                                            <span>Sign Out</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="tm-auth-btns">
                                <Link to="/login" className="tm-btn-ghost">Sign In</Link>
                                <Link to="/signup" className="tm-btn-nav-primary">Join Now</Link>
                            </div>
                        )}
                    </div>

                    {/* Mobile Hamburger Button */}
                    <button 
                        type="button" 
                        className="tm-mobile-menu-btn" 
                        onClick={() => setIsMenuOpen(!isMenuOpen)}
                        aria-label={isMenuOpen ? "Close navigation" : "Open navigation"}
                        aria-expanded={isMenuOpen}
                    >
                        <i className={`fas ${isMenuOpen ? 'fa-xmark' : 'fa-bars'}`}></i>
                    </button>
                </div>
            </div>

            {/* Mobile Drawer */}
            <div className={`tm-mobile-drawer ${isMenuOpen ? 'active' : ''}`}>
                <div className="tm-drawer-header">
                    <span className="tm-brand-logo">
                        <span className="tm-brand-icon"><i className="fas fa-leaf"></i></span>
                        <span className="tm-brand-text">Terra<span className="tm-accent">Mart</span></span>
                    </span>
                    <button type="button" className="tm-close-drawer-btn" onClick={() => setIsMenuOpen(false)} aria-label="Close menu">
                        <i className="fas fa-xmark"></i>
                    </button>
                </div>

                <div className="tm-drawer-search">
                    <input 
                        type="text" 
                        placeholder="Search products..." 
                        value={navSearch}
                        onChange={(e) => setNavSearch(e.target.value)}
                        onKeyDown={handleNavSearch}
                    />
                    <button type="button" onClick={executeSearch} aria-label="Search"><i className="fas fa-magnifying-glass"></i></button>
                </div>

                <ul className="tm-drawer-nav-list">
                    {navLinks.map((link) => (
                        <li key={link.name}>
                            {link.path.startsWith('/#') ? (
                                <a href={link.path} onClick={() => setIsMenuOpen(false)}>{link.name}</a>
                            ) : (
                                <Link to={link.path} onClick={() => setIsMenuOpen(false)}>{link.name}</Link>
                            )}
                        </li>
                    ))}

                    <div className="tm-drawer-divider"></div>

                    {currentUser ? (
                        <>
                            <li><Link to={getDashboardPath()} onClick={() => setIsMenuOpen(false)}>My Dashboard</Link></li>
                            {userRole === 'customer' && (
                                <>
                                    <li><Link to="/customer/orders" onClick={() => setIsMenuOpen(false)}>My Orders</Link></li>
                                    <li><Link to="/customer/profile" onClick={() => setIsMenuOpen(false)}>My Profile</Link></li>
                                    <li><Link to="/wishlist" onClick={() => setIsMenuOpen(false)}>Wishlist ({wishlistCount})</Link></li>
                                    <li><Link to="/cart" onClick={() => setIsMenuOpen(false)}>Cart ({cartCount})</Link></li>
                                </>
                            )}
                            <li><button type="button" onClick={handleLogout} className="tm-drawer-logout">Sign Out</button></li>
                        </>
                    ) : (
                        <>
                            <li><Link to="/wishlist" onClick={() => setIsMenuOpen(false)}>Wishlist ({wishlistCount})</Link></li>
                            <li><Link to="/cart" onClick={() => setIsMenuOpen(false)}>Cart ({cartCount})</Link></li>
                            <div className="tm-drawer-auth-actions">
                                <Link to="/login" onClick={() => setIsMenuOpen(false)} className="tm-btn-ghost">Sign In</Link>
                                <Link to="/signup" onClick={() => setIsMenuOpen(false)} className="tm-btn-nav-primary">Create Account</Link>
                            </div>
                        </>
                    )}
                </ul>
            </div>
        </nav>
    );
};

export default Navbar;
