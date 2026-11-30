import React from 'react';
import { Link } from 'react-router-dom';

const Footer = () => {
    const scrollToTop = () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    return (
        <footer className="tm-footer">
            <div className="tm-footer-top">
                <div className="container tm-footer-grid">
                    {/* Brand Column */}
                    <div className="tm-footer-brand-col">
                        <Link to="/" className="tm-footer-logo" onClick={scrollToTop}>
                            <span className="footer-logo-icon">
                                <i className="fas fa-leaf"></i>
                            </span>
                            <span className="footer-logo-text">TerraMart</span>
                        </Link>
                        <p className="tm-footer-tagline">
                            Technology for a greener tomorrow. Empowering individuals and organizations to adopt verified sustainable innovations with measurable environmental impact.
                        </p>
                        <div className="tm-footer-socials">
                            <a href="https://github.com" target="_blank" rel="noopener noreferrer" aria-label="GitHub" className="social-pill">
                                <i className="fab fa-github"></i>
                            </a>
                            <a href="https://linkedin.com" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn" className="social-pill">
                                <i className="fab fa-linkedin-in"></i>
                            </a>
                            <a href="https://twitter.com" target="_blank" rel="noopener noreferrer" aria-label="Twitter" className="social-pill">
                                <i className="fab fa-twitter"></i>
                            </a>
                            <a href="https://instagram.com" target="_blank" rel="noopener noreferrer" aria-label="Instagram" className="social-pill">
                                <i className="fab fa-instagram"></i>
                            </a>
                        </div>
                    </div>

                    {/* Column 2: Marketplace */}
                    <div className="tm-footer-col">
                        <h4 className="footer-col-title">Marketplace</h4>
                        <ul className="footer-links-list">
                            <li><Link to="/customer">Explore All Products</Link></li>
                            <li><Link to="/customer?q=Solar">Solar Energy Tech</Link></li>
                            <li><Link to="/customer?q=Battery">Energy Storage</Link></li>
                            <li><Link to="/customer?q=Appliances">Eco Appliances</Link></li>
                            <li><Link to="/customer?q=Electronics">Circular Electronics</Link></li>
                        </ul>
                    </div>

                    {/* Column 3: Platform */}
                    <div className="tm-footer-col">
                        <h4 className="footer-col-title">Platform</h4>
                        <ul className="footer-links-list">
                            <li><Link to="/#about">About TerraMart</Link></li>
                            <li><Link to="/#why-us">Why Choose Us</Link></li>
                            <li><Link to="/#categories">Category Directory</Link></li>
                            <li><Link to="/signup">Become a Vendor</Link></li>
                            <li><Link to="/customer">Buyer Protection</Link></li>
                        </ul>
                    </div>

                    {/* Column 4: Commitments & Trust */}
                    <div className="tm-footer-col">
                        <h4 className="footer-col-title">Eco Standards</h4>
                        <p className="footer-eco-desc">
                            Every hardware device on TerraMart is evaluated with our verified Eco-Rating system to guarantee circularity, low wattage, and clean sourcing.
                        </p>
                        <div className="footer-eco-badge">
                            <i className="fas fa-certificate"></i>
                            <span>100% Carbon-Neutral Digital Infrastructure</span>
                        </div>
                    </div>
                </div>
            </div>

            {/* Bottom Bar */}
            <div className="tm-footer-bottom">
                <div className="container footer-bottom-layout">
                    <p className="copyright-text">
                        &copy; {new Date().getFullYear()} TerraMart Inc. All rights reserved. Built for a sustainable future.
                    </p>
                    <div className="footer-bottom-actions">
                        <Link to="#" className="legal-link">Privacy Policy</Link>
                        <span className="dot-divider">•</span>
                        <Link to="#" className="legal-link">Terms of Service</Link>
                        <span className="dot-divider">•</span>
                        <button type="button" onClick={scrollToTop} className="back-to-top-btn" aria-label="Back to top">
                            <span>Top</span>
                            <i className="fas fa-arrow-up"></i>
                        </button>
                    </div>
                </div>
            </div>
        </footer>
    );
};

export default Footer;
