import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { resolveHomePathForUser } from '../utils/accessControl';

const ProtectedRoute = ({ children, requiredRole, allowVendorStatuses = null }) => {
    const {
        currentUser,
        userRole,
        vendorStatus,
        accountStatus,
        loading,
    } = useAuth();

    if (loading) {
        return (
            <div style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: '100vh',
                background: '#F7F9F7',
                gap: '16px',
            }}>
                <div style={{
                    width: '44px',
                    height: '44px',
                    border: '3px solid #E2E8F0',
                    borderTop: '3px solid #0CAF78',
                    borderRadius: '50%',
                    animation: 'spin 0.8s linear infinite',
                }} />
                <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
                <span style={{ color: '#64748B', fontWeight: 600, fontSize: '0.95rem' }}>
                    Verifying session…
                </span>
            </div>
        );
    }

    if (!currentUser) {
        return <Navigate to="/login" replace />;
    }

    if (accountStatus === 'suspended' && userRole !== 'vendor' && !allowVendorStatuses) {
        return <Navigate to="/account-suspended" replace />;
    }

    if (!userRole) {
        return <Navigate to="/complete-profile" replace />;
    }

    if (requiredRole && userRole !== requiredRole) {
        return <Navigate to={resolveHomePathForUser(userRole, vendorStatus, accountStatus)} replace />;
    }

    if (requiredRole === 'vendor') {
        const effectiveVendorStatus = accountStatus === 'suspended'
            ? 'suspended'
            : (vendorStatus || 'pending');

        if (Array.isArray(allowVendorStatuses)) {
            if (!allowVendorStatuses.includes(effectiveVendorStatus)) {
                return <Navigate to={resolveHomePathForUser('vendor', effectiveVendorStatus, accountStatus)} replace />;
            }
        } else if (effectiveVendorStatus !== 'approved') {
            return <Navigate to={resolveHomePathForUser('vendor', effectiveVendorStatus, accountStatus)} replace />;
        }
    }

    return children;
};

export default ProtectedRoute;
