import React, { useState } from 'react';
import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

const VendorNavbar = ({
    logo,
    storeName = 'Vendor Store',
    pendingOrders = 0,
    isOpen = false,
    onClose = () => {},
}) => {
    const navigate = useNavigate();
    const { logout } = useAuth();
    const [failedLogoUrl, setFailedLogoUrl] = useState(null);

    const handleLogout = async () => {
        try {
            await logout();
        } catch (e) {
            console.error('Logout error:', e);
        }
        onClose();
        navigate('/login');
    };

    const showCustomLogo = Boolean(logo) && failedLogoUrl !== logo;

    return (
        <aside className={`sidebar ${isOpen ? 'open' : ''}`} id="vendor-sidebar" aria-label="Vendor navigation">
            <div className="sidebar-header">
                <div className="logo-icon">
                    {showCustomLogo ? (
                        <img
                            src={logo}
                            alt="TerraMart Logo"
                            onError={() => setFailedLogoUrl(logo)}
                        />
                    ) : (
                        <span className="logo-icon-default" aria-hidden="true">
                            <i className="fas fa-leaf"></i>
                        </span>
                    )}
                </div>
                <div className="sidebar-brand-text">
                    <h2 className="sidebar-brand-title">Terra<span>Mart</span></h2>
                    <span className="sidebar-brand-sub" title={storeName}>{storeName}</span>
                </div>
                <button
                    type="button"
                    className="sidebar-close-btn"
                    aria-label="Close navigation menu"
                    onClick={onClose}
                >
                    <i className="fas fa-times" aria-hidden="true"></i>
                </button>
            </div>

            <nav className="sidebar-nav" aria-label="Vendor menu">
                <div className="sidebar-section-label">Storefront</div>
                <ul>
                    <li>
                        <NavLink
                            to="/vendor/dashboard"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-th-large" aria-hidden="true"></i>
                            <span>Overview</span>
                        </NavLink>
                    </li>
                    <li>
                        <NavLink
                            to="/vendor/products"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-box-open" aria-hidden="true"></i>
                            <span>Products</span>
                        </NavLink>
                    </li>
                    <li>
                        <NavLink
                            to="/vendor/add-product"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-plus-circle" aria-hidden="true"></i>
                            <span>Add Product</span>
                        </NavLink>
                    </li>
                    <li>
                        <NavLink
                            to="/vendor/orders"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-receipt" aria-hidden="true"></i>
                            <span>Orders</span>
                            {pendingOrders > 0 && (
                                <span className="sidebar-badge">{pendingOrders}</span>
                            )}
                        </NavLink>
                    </li>
                </ul>

                <div className="sidebar-section-label">Insights &amp; Store</div>
                <ul>
                    <li>
                        <NavLink
                            to="/vendor/analytics"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-chart-line" aria-hidden="true"></i>
                            <span>Analytics</span>
                        </NavLink>
                    </li>
                    <li>
                        <NavLink
                            to="/vendor/reviews"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-comment-dots" aria-hidden="true"></i>
                            <span>Reviews</span>
                        </NavLink>
                    </li>
                    <li>
                        <NavLink
                            to="/vendor/settings"
                            className={({ isActive }) => (isActive ? 'active' : '')}
                            onClick={onClose}
                        >
                            <i className="fas fa-sliders" aria-hidden="true"></i>
                            <span>Settings</span>
                        </NavLink>
                    </li>
                </ul>
            </nav>

            <div className="sidebar-footer">
                <Link to="/" className="sidebar-storefront-link" onClick={onClose}>
                    <i className="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>
                    <span>Marketplace Home</span>
                </Link>
                <button type="button" onClick={handleLogout} className="sidebar-footer-btn">
                    <i className="fas fa-sign-out-alt" aria-hidden="true"></i>
                    <span>Logout</span>
                </button>
            </div>
        </aside>
    );
};

export default VendorNavbar;
