import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { database, ref, get } from '../firebase/config';
import Navbar from '../component/Navbar';
import ProductCard from '../component/ProductCard';
import Footer from '../component/Footer';
import '../assets/css/landing.css';

// Curated Category Discovery Data - Utilizing verified local assets to guarantee 100% reliability
const CATEGORIES = [
    {
        name: 'Solar Energy',
        desc: 'High-efficiency rooftop panels, portable arrays & solar inverters',
        image: '/asset/solar_powered_light.jpg',
        icon: 'fas fa-solar-panel',
        query: 'Solar'
    },
    {
        name: 'Energy Storage',
        desc: 'Next-gen lithium backup batteries & home power storage stations',
        image: '/asset/green.jpg',
        icon: 'fas fa-car-battery',
        query: 'Battery'
    },
    {
        name: 'Eco Appliances',
        desc: 'Ultra-low wattage smart cooling, cooking & climate systems',
        image: '/asset/eco_friendly_appliancse.jpg',
        icon: 'fas fa-plug-circle-check',
        query: 'Appliances'
    },
    {
        name: 'Electronics',
        desc: 'Circular devices, bio-based accessories & recycled components',
        image: '/asset/biodegradable_phonecase.jpg',
        icon: 'fas fa-microchip',
        query: 'Electronics'
    },
    {
        name: 'Home Goods',
        desc: 'Sustainable water purifiers, circadian LED lighting & air care',
        image: '/asset/Recycled_paper.jpg',
        icon: 'fas fa-couch',
        query: 'Home Goods'
    },
    {
        name: 'Wind Power',
        desc: 'Aerodynamic residential micro-turbines & clean kinetic systems',
        image: '/asset/grr.jpg',
        icon: 'fas fa-wind',
        query: 'Wind'
    },
    {
        name: 'Personal Care',
        desc: 'Zero-waste electric grooming & energy-efficient personal wellness',
        image: '/asset/eco_friendly_bottle.jpg',
        icon: 'fas fa-spa',
        query: 'Personal Care'
    }
];

const Home = () => {
    const [aboutContent, setAboutContent] = useState(null);
    const [featuredProducts, setFeaturedProducts] = useState([]);
    const [loadingProducts, setLoadingProducts] = useState(true);
    const navigate = useNavigate();

    useEffect(() => {
        // Fetch About Story & Stats from RTDB
        const fetchAbout = async () => {
            try {
                const aboutRef = ref(database, 'about');
                const snapshot = await get(aboutRef);
                if (snapshot.exists()) {
                    setAboutContent(snapshot.val());
                }
            } catch (err) {
                console.error("Error loading about content:", err);
            }
        };

        // Fetch Featured Approved Products from trusted public_products node
        const fetchProducts = async () => {
            try {
                setLoadingProducts(true);
                const productsRef = ref(database, 'public_products');
                const snapshot = await get(productsRef);
                if (snapshot.exists()) {
                    const data = snapshot.val();
                    const list = Object.keys(data)
                        .map(key => ({
                            id: key,
                            ...data[key],
                            displayName: data[key].productName || data[key].name || 'Eco Product',
                            displayPrice: data[key].price || '0.00',
                            displayCategory: data[key].category || 'Environmental',
                            displayEcoRating: data[key].ecoRating || '8',
                        }))
                        .filter(p => p.status === 'approved');
                    setFeaturedProducts(list.slice(0, 8));
                } else {
                    setFeaturedProducts([]);
                }
            } catch (err) {
                console.error("Error loading featured products:", err);
                setFeaturedProducts([]);
            } finally {
                setLoadingProducts(false);
            }
        };

        fetchAbout();
        fetchProducts();
    }, []);

    const handleCategoryClick = (query) => {
        navigate(`/customer?q=${encodeURIComponent(query)}`);
    };

    return (
        <div className="tm-landing-wrapper">
            <Navbar />

            {/* =================================================================
                1. HERO SECTION
                ================================================================= */}
            <header className="tm-hero-section">
                <div className="tm-hero-glow glow-top"></div>
                <div className="tm-hero-glow glow-bottom"></div>

                <div className="container tm-hero-grid">
                    {/* Left Hero Content */}
                    <div className="tm-hero-content">
                        <div className="tm-hero-badge">
                            <span className="badge-pulse-dot"></span>
                            <span>Sustainable Technology Marketplace</span>
                        </div>

                        <h1 className="tm-hero-title">
                            Shop Smarter. <br />
                            <span className="tm-highlight-emerald">Live Greener.</span>
                        </h1>

                        <p className="tm-hero-description">
                            Welcome to <strong>TerraMart</strong> — the premier curated marketplace for verified renewable energy systems, low-carbon smart home technology, and circular innovations designed for a cleaner tomorrow.
                        </p>

                        <div className="tm-hero-actions">
                            <Link to="/customer" className="tm-btn-primary">
                                <span>Explore Marketplace</span>
                                <i className="fas fa-arrow-right"></i>
                            </Link>
                            <a href="#categories" className="tm-btn-secondary">
                                <span>Discover Categories</span>
                                <i className="fas fa-chevron-down"></i>
                            </a>
                        </div>

                        {/* Verified Marketplace Statistics */}
                        <div className="tm-hero-metrics">
                            <div className="tm-metric-item">
                                <span className="tm-metric-number">
                                    {aboutContent?.stats?.activeUsers || '10k+'}
                                </span>
                                <span className="tm-metric-label">Active Consumers</span>
                            </div>
                            <div className="tm-metric-divider"></div>
                            <div className="tm-metric-item">
                                <span className="tm-metric-number">
                                    {aboutContent?.stats?.verifiedProducts || '5k+'}
                                </span>
                                <span className="tm-metric-label">Verified Products</span>
                            </div>
                            <div className="tm-metric-divider"></div>
                            <div className="tm-metric-item">
                                <span className="tm-metric-number">
                                    {aboutContent?.stats?.co2Saved || '450k+'}T
                                </span>
                                <span className="tm-metric-label">CO₂ Offset (Tons)</span>
                            </div>
                        </div>
                    </div>

                    {/* Right Hero Visual Showcase */}
                    <div className="tm-hero-visual-side">
                        <div className="tm-hero-card-container">
                            {/* Floating Info Badges */}
                            <div className="tm-floating-badge badge-top">
                                <span className="floating-icon"><i className="fas fa-bolt"></i></span>
                                <div className="floating-text">
                                    <strong>Clean Energy Driven</strong>
                                    <small>Zero-Fossil Solutions</small>
                                </div>
                            </div>

                            <div className="tm-floating-badge badge-bottom">
                                <span className="floating-icon"><i className="fas fa-leaf"></i></span>
                                <div className="floating-text">
                                    <strong>100% Eco-Verified</strong>
                                    <small>Audited Hardware Standards</small>
                                </div>
                            </div>

                            {/* Main High-Quality Renewable Hardware Image */}
                            <div className="tm-hero-image-frame">
                                <img 
                                    src="/asset/solar_powered_light.jpg" 
                                    alt="Sustainable Renewable Technology Infrastructure" 
                                    className="tm-hero-img"
                                    onError={(e) => {
                                        e.currentTarget.onerror = null;
                                        e.currentTarget.src = '/asset/green.jpg';
                                    }}
                                />
                                <div className="tm-hero-frame-overlay"></div>
                            </div>
                        </div>
                    </div>
                </div>
            </header>

            {/* =================================================================
                2. CATEGORY DISCOVERY SECTION
                ================================================================= */}
            <section id="categories" className="tm-categories-section">
                <div className="container">
                    <div className="tm-section-header text-center">
                        <span className="tm-section-pill">Browse Catalog</span>
                        <h2 className="tm-section-title">Explore by Category</h2>
                        <p className="tm-section-subtitle">
                            Discover clean energy generators, circular gadgets, and certified sustainable home systems.
                        </p>
                    </div>

                    <div className="tm-category-grid">
                        {CATEGORIES.map((cat) => (
                            <div 
                                key={cat.name} 
                                className="tm-category-card"
                                onClick={() => handleCategoryClick(cat.query)}
                                role="button"
                                tabIndex={0}
                                onKeyDown={(e) => { if (e.key === 'Enter') handleCategoryClick(cat.query); }}
                                aria-label={`Browse ${cat.name}`}
                            >
                                <img 
                                    src={cat.image} 
                                    alt={cat.name} 
                                    className="cat-card-bg" 
                                    loading="lazy"
                                    onError={(e) => {
                                        e.currentTarget.onerror = null;
                                        e.currentTarget.src = '/asset/green.jpg';
                                    }}
                                />
                                <div className="cat-card-overlay"></div>

                                <div className="cat-card-content">
                                    <div className="cat-card-icon-pill">
                                        <i className={cat.icon}></i>
                                    </div>
                                    <div className="cat-card-info">
                                        <h3 className="cat-title">{cat.name}</h3>
                                        <p className="cat-desc">{cat.desc}</p>
                                    </div>
                                    <span className="cat-action-arrow">
                                        <i className="fas fa-arrow-right"></i>
                                    </span>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            {/* =================================================================
                3. FEATURED PRODUCTS SECTION
                ================================================================= */}
            <section id="featured" className="tm-featured-section">
                <div className="container">
                    <div className="tm-section-header-split">
                        <div>
                            <span className="tm-section-pill">Curated Hardware</span>
                            <h2 className="tm-section-title">Featured Sustainable Innovations</h2>
                            <p className="tm-section-subtitle">
                                Top-rated green tech ready for immediate deployment with proven lifecycle efficiency.
                            </p>
                        </div>
                        <Link to="/customer" className="tm-link-view-all">
                            <span>View All Products</span>
                            <i className="fas fa-arrow-right"></i>
                        </Link>
                    </div>

                    {loadingProducts ? (
                        <div className="tm-product-skeletons-grid">
                            {[1, 2, 3, 4].map((n) => (
                                <div key={n} className="tm-skeleton-box">
                                    <div className="skeleton-media skel-shimmer"></div>
                                    <div className="skeleton-lines">
                                        <div className="skel-line w-75 skel-shimmer"></div>
                                        <div className="skel-line w-50 skel-shimmer"></div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : featuredProducts.length > 0 ? (
                        <div className="tm-featured-products-grid">
                            {featuredProducts.map((product) => (
                                <ProductCard key={product.id} product={product} />
                            ))}
                        </div>
                    ) : (
                        <div className="tm-empty-featured">
                            <i className="fas fa-box-open"></i>
                            <p>No featured products found. Explore our marketplace for available items.</p>
                            <Link to="/customer" className="tm-btn-primary">Browse Marketplace</Link>
                        </div>
                    )}
                </div>
            </section>

            {/* =================================================================
                4. WHY CHOOSE TERRAMART (BENEFITS)
                ================================================================= */}
            <section id="why-us" className="tm-why-section">
                <div className="container">
                    <div className="tm-section-header text-center">
                        <span className="tm-section-pill">Our Principles</span>
                        <h2 className="tm-section-title">Why Choose TerraMart?</h2>
                        <p className="tm-section-subtitle">
                            Every purchase on our platform directly contributes to sustainable manufacturing and reduced carbon output.
                        </p>
                    </div>

                    <div className="tm-benefits-grid">
                        <div className="tm-benefit-card">
                            <div className="benefit-icon-box">
                                <i className="fas fa-shield-halved"></i>
                            </div>
                            <h3 className="benefit-card-title">Verified Eco Ratings</h3>
                            <p className="benefit-card-text">
                                Every hardware device is scored based on material sourcing, energy efficiency, repairability, and operational carbon footprint.
                            </p>
                        </div>

                        <div className="tm-benefit-card">
                            <div className="benefit-icon-box">
                                <i className="fas fa-chart-pie"></i>
                            </div>
                            <h3 className="benefit-card-title">Real-Time Impact Tracking</h3>
                            <p className="benefit-card-text">
                                View instant metrics on estimated kilowatt-hours generated and metric tons of carbon offset directly inside your customer dashboard.
                            </p>
                        </div>

                        <div className="tm-benefit-card">
                            <div className="benefit-icon-box">
                                <i className="fas fa-truck-ramp-box"></i>
                            </div>
                            <h3 className="benefit-card-title">Low-Emission Logistics</h3>
                            <p className="benefit-card-text">
                                We partner with certified green delivery fleets and utilize consolidated routing to ensure minimal emissions from factory to doorstep.
                            </p>
                        </div>

                        <div className="tm-benefit-card">
                            <div className="benefit-icon-box">
                                <i className="fas fa-recycle"></i>
                            </div>
                            <h3 className="benefit-card-title">Circular Economy First</h3>
                            <p className="benefit-card-text">
                                Prioritizing modular, repairable architectures and certified recycling return paths to eliminate electronic waste accumulation.
                            </p>
                        </div>
                    </div>
                </div>
            </section>

            {/* =================================================================
                5. ABOUT US & STORY SECTION
                ================================================================= */}
            <section id="about" className="tm-about-section">
                <div className="container tm-about-layout">
                    <div className="tm-about-visual-side">
                        <div className="about-img-frame">
                            <img 
                                src="/asset/maeketplace_management.png" 
                                alt="TerraMart Sustainable Technology Initiative" 
                                className="about-main-img"
                                loading="lazy"
                                onError={(e) => {
                                    e.currentTarget.onerror = null;
                                    e.currentTarget.src = '/asset/green.jpg';
                                }}
                            />
                            <div className="about-badge-card">
                                <i className="fas fa-award"></i>
                                <div>
                                    <strong>Certified Green Marketplace</strong>
                                    <span>Verified by Sustainable Commerce Standards</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="tm-about-content-side">
                        <span className="tm-section-pill">About TerraMart</span>
                        <h2 className="tm-section-title">
                            Bridging the Gap Between <br />
                            <span className="tm-highlight-emerald">Technology & Nature</span>
                        </h2>

                        <p className="about-paragraph">
                            {aboutContent?.story || "Founded on the belief that cutting-edge technology and environmental stewardship must move forward together, TerraMart provides a curated ecosystem where sustainable innovators, hardware engineers, and eco-conscious consumers unite to accelerate the clean energy transition."}
                        </p>

                        <p className="about-paragraph secondary">
                            From off-grid solar generators to low-wattage smart appliances, every product listed undergoes stringent evaluation so you can build a sustainable lifestyle with complete confidence.
                        </p>

                        <div className="about-metrics-row">
                            <div className="about-metric-card">
                                <span className="metric-val">{aboutContent?.stats?.co2Saved || '450k+'}T</span>
                                <span className="metric-lbl">Tons of CO₂ Saved</span>
                            </div>
                            <div className="about-metric-card">
                                <span className="metric-val">{aboutContent?.stats?.productsSold || '100%'}</span>
                                <span className="metric-lbl">Verified Eco Products</span>
                            </div>
                        </div>

                        <div className="about-cta-row">
                            <Link to="/customer" className="tm-btn-primary">
                                <span>Join the Movement</span>
                                <i className="fas fa-arrow-right"></i>
                            </Link>
                        </div>
                    </div>
                </div>
            </section>

            {/* =================================================================
                6. FOOTER
                ================================================================= */}
            <Footer />
        </div>
    );
};

export default Home;
