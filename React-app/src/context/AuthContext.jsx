import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { auth, database, ref, get, onValue } from '../firebase/config';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { resolveEffectiveAuthState, clearPendingOnboardingRole } from '../utils/accessControl';

const AuthContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
    return useContext(AuthContext);
};

export const AuthProvider = ({ children }) => {
    const [currentUser, setCurrentUser] = useState(null);
    const [userProfile, setUserProfile] = useState(null);
    const [userRole, setUserRole] = useState(null);
    const [accountStatus, setAccountStatus] = useState('active');
    const [vendorProfile, setVendorProfile] = useState(null);
    const [vendorStatus, setVendorStatus] = useState(null);
    const [isAdminVerified, setIsAdminVerified] = useState(false);
    const [profileMissing, setProfileMissing] = useState(false);
    const [loading, setLoading] = useState(true);
    const [authBootstrapping, setAuthBootstrapping] = useState(true);

    const authSequenceRef = useRef(0);
    const latestClaimsRef = useRef({});
    const latestUserDataRef = useRef(null);
    const latestVendorDataRef = useRef(null);
    const lastRoleRefreshKeyRef = useRef('');
    const lastVendorRefreshKeyRef = useRef('');
    const lastStatusRefreshKeyRef = useRef('');

    const applyResolvedState = useCallback((user, claims, userData, vendorData) => {
        const resolved = resolveEffectiveAuthState({ claims, userData, vendorData });
        setCurrentUser(user);
        setUserProfile(userData);
        setVendorProfile(vendorData);
        setIsAdminVerified(resolved.isAdminVerified);
        setUserRole(resolved.userRole);
        setAccountStatus(resolved.accountStatus);
        setVendorStatus(resolved.vendorStatus);
        setProfileMissing(resolved.profileMissing);
        return resolved;
    }, []);

    const resetAuthState = useCallback(() => {
        latestClaimsRef.current = {};
        latestUserDataRef.current = null;
        latestVendorDataRef.current = null;
        lastRoleRefreshKeyRef.current = '';
        lastVendorRefreshKeyRef.current = '';
        lastStatusRefreshKeyRef.current = '';
        setCurrentUser(null);
        setUserProfile(null);
        setUserRole(null);
        setAccountStatus('active');
        setVendorProfile(null);
        setVendorStatus(null);
        setIsAdminVerified(false);
        setProfileMissing(false);
    }, []);

    useEffect(() => {
        let unsubscribeUserDoc = null;
        let unsubscribeVendorDoc = null;
        let activeSafetyTimer = null;

        const cleanupListeners = () => {
            if (unsubscribeUserDoc) {
                unsubscribeUserDoc();
                unsubscribeUserDoc = null;
            }
            if (unsubscribeVendorDoc) {
                unsubscribeVendorDoc();
                unsubscribeVendorDoc = null;
            }
        };

        const clearSafetyTimer = () => {
            if (activeSafetyTimer) {
                clearTimeout(activeSafetyTimer);
                activeSafetyTimer = null;
            }
        };

        const settleSession = () => {
            clearSafetyTimer();
            setLoading(false);
            setAuthBootstrapping(false);
        };

        const armSafetyTimer = (runId) => {
            clearSafetyTimer();
            activeSafetyTimer = setTimeout(() => {
                if (authSequenceRef.current === runId) {
                    console.warn('Auth initialization safety timer triggered (5s).');
                    settleSession();
                }
            }, 5000);
        };

        // Guard initial hydration before first onAuthStateChanged callback
        armSafetyTimer(authSequenceRef.current);

        const unsubscribeAuth = onAuthStateChanged(auth, async (user) => {
            const runId = ++authSequenceRef.current;
            cleanupListeners();

            if (!user) {
                resetAuthState();
                settleSession();
                return;
            }

            setLoading(true);
            armSafetyTimer(runId);
            lastRoleRefreshKeyRef.current = '';
            lastVendorRefreshKeyRef.current = '';
            lastStatusRefreshKeyRef.current = '';

            try {
                const tokenResult = await user.getIdTokenResult();
                if (authSequenceRef.current !== runId) return;

                latestClaimsRef.current = tokenResult?.claims || {};

                // Strictly read only this UID's profile (no table scan fallback)
                const userRef = ref(database, `users/${user.uid}`);

                unsubscribeUserDoc = onValue(
                    userRef,
                    (snapshot) => {
                        if (authSequenceRef.current !== runId) return;

                        if (unsubscribeVendorDoc) {
                            unsubscribeVendorDoc();
                            unsubscribeVendorDoc = null;
                        }

                        if (!snapshot.exists()) {
                            latestUserDataRef.current = null;
                            latestVendorDataRef.current = null;
                            applyResolvedState(user, latestClaimsRef.current, null, null);
                            settleSession();
                            return;
                        }

                        const data = snapshot.val();
                        latestUserDataRef.current = data;

                        const initialResolved = applyResolvedState(
                            user,
                            latestClaimsRef.current,
                            data,
                            latestVendorDataRef.current
                        );

                        // Refresh Firebase ID token automatically once per role/status mismatch
                        const claimsRole = latestClaimsRef.current?.role || null;
                        const roleMismatchKey = `${data.role || ''}:${claimsRole || ''}:${latestClaimsRef.current?.admin === true}`;
                        if (data.role && claimsRole !== data.role && lastRoleRefreshKeyRef.current !== roleMismatchKey) {
                            lastRoleRefreshKeyRef.current = roleMismatchKey;
                            user.getIdTokenResult(true).then((fresh) => {
                                if (authSequenceRef.current === runId && fresh?.claims) {
                                    latestClaimsRef.current = fresh.claims;
                                    applyResolvedState(
                                        user,
                                        latestClaimsRef.current,
                                        latestUserDataRef.current,
                                        latestVendorDataRef.current
                                    );
                                }
                            }).catch(() => {});
                        }

                        const claimsAcctStatus = latestClaimsRef.current?.accountStatus || 'active';
                        const acctMismatchKey = `${initialResolved.accountStatus}:${claimsAcctStatus}`;
                        if (
                            data.accountStatus &&
                            claimsAcctStatus !== initialResolved.accountStatus &&
                            lastStatusRefreshKeyRef.current !== acctMismatchKey
                        ) {
                            lastStatusRefreshKeyRef.current = acctMismatchKey;
                            user.getIdTokenResult(true).then((fresh) => {
                                if (authSequenceRef.current === runId && fresh?.claims) {
                                    latestClaimsRef.current = fresh.claims;
                                    applyResolvedState(
                                        user,
                                        latestClaimsRef.current,
                                        latestUserDataRef.current,
                                        latestVendorDataRef.current
                                    );
                                }
                            }).catch(() => {});
                        }

                        if (initialResolved.userRole === 'vendor') {
                            const vendorRef = ref(database, `vendors/${user.uid}`);
                            unsubscribeVendorDoc = onValue(
                                vendorRef,
                                (vSnap) => {
                                    if (authSequenceRef.current !== runId) return;
                                    const vData = vSnap.exists() ? vSnap.val() : null;
                                    latestVendorDataRef.current = vData;
                                    const vResolved = applyResolvedState(
                                        user,
                                        latestClaimsRef.current,
                                        latestUserDataRef.current,
                                        vData
                                    );

                                    const vClaimsStatus = latestClaimsRef.current?.vendorStatus || null;
                                    const vKey = `v:${vResolved.vendorStatus || ''}:${vClaimsStatus || ''}`;
                                    if (vResolved.vendorStatus && vClaimsStatus !== vResolved.vendorStatus && lastVendorRefreshKeyRef.current !== vKey) {
                                        lastVendorRefreshKeyRef.current = vKey;
                                        user.getIdTokenResult(true).then((fresh) => {
                                            if (authSequenceRef.current === runId && fresh?.claims) {
                                                latestClaimsRef.current = fresh.claims;
                                                applyResolvedState(
                                                    user,
                                                    latestClaimsRef.current,
                                                    latestUserDataRef.current,
                                                    latestVendorDataRef.current
                                                );
                                            }
                                        }).catch(() => {});
                                    }

                                    settleSession();
                                },
                                (vErr) => {
                                    if (authSequenceRef.current !== runId) return;
                                    console.error('Vendor listener error:', vErr);
                                    latestVendorDataRef.current = null;
                                    applyResolvedState(user, latestClaimsRef.current, latestUserDataRef.current, null);
                                    settleSession();
                                }
                            );
                        } else {
                            latestVendorDataRef.current = null;
                            applyResolvedState(user, latestClaimsRef.current, data, null);
                            settleSession();
                        }
                    },
                    (uErr) => {
                        if (authSequenceRef.current !== runId) return;
                        console.error('User profile listener error:', uErr);
                        latestUserDataRef.current = null;
                        latestVendorDataRef.current = null;
                        applyResolvedState(user, latestClaimsRef.current, null, null);
                        settleSession();
                    }
                );
            } catch (authError) {
                if (authSequenceRef.current !== runId) return;
                console.error('Auth Listener Error:', authError);
                setCurrentUser(user);
                settleSession();
            }
        });

        return () => {
            clearSafetyTimer();
            cleanupListeners();
            unsubscribeAuth();
        };
    }, [applyResolvedState, resetAuthState]);

    const refreshAuthSession = useCallback(async () => {
        const activeUser = auth.currentUser;
        if (!activeUser) return null;

        const tokenResult = await activeUser.getIdTokenResult(true);
        const claims = tokenResult?.claims || {};
        latestClaimsRef.current = claims;

        const userSnap = await get(ref(database, `users/${activeUser.uid}`));
        const uData = userSnap.exists() ? userSnap.val() : null;
        latestUserDataRef.current = uData;

        const preResolved = resolveEffectiveAuthState({ claims, userData: uData, vendorData: null });
        let vData = null;
        if (preResolved.userRole === 'vendor') {
            const vSnap = await get(ref(database, `vendors/${activeUser.uid}`));
            vData = vSnap.exists() ? vSnap.val() : null;
        }
        latestVendorDataRef.current = vData;

        const finalResolved = applyResolvedState(activeUser, claims, uData, vData);
        setLoading(false);
        setAuthBootstrapping(false);

        return {
            role: finalResolved.userRole,
            vendorStatus: finalResolved.vendorStatus,
            accountStatus: finalResolved.accountStatus,
            isAdminVerified: finalResolved.isAdminVerified,
            profileMissing: finalResolved.profileMissing,
        };
    }, [applyResolvedState]);

    const logout = async () => {
        clearPendingOnboardingRole();
        await signOut(auth);
        resetAuthState();
        setLoading(false);
        setAuthBootstrapping(false);
    };

    const value = {
        currentUser,
        userProfile,
        userRole,
        accountStatus,
        vendorProfile,
        vendorStatus,
        isAdminVerified,
        profileMissing,
        refreshAuthSession,
        logout,
        loading,
    };

    return (
        <AuthContext.Provider value={value}>
            {authBootstrapping ? (
                <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    alignItems: 'center',
                    height: '100vh',
                    fontFamily: 'Plus Jakarta Sans, Inter, sans-serif',
                    background: '#F7F9F7'
                }}>
                    <div className="spinner"></div>
                    <span style={{ fontSize: '1rem', color: '#123D2C', fontWeight: '600', marginTop: '20px' }}>
                        Verifying TerraMart session...
                    </span>
                </div>
            ) : children}
        </AuthContext.Provider>
    );
};
