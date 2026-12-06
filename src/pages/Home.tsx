import React, { useEffect, useState } from 'react';
import { useAuth, isAdminEmail } from '../contexts/AuthContext';
import { signIn, signOut, db } from '../lib/firebase';
import { collection, query, onSnapshot } from 'firebase/firestore';
import { Link, useNavigate } from 'react-router-dom';
import { 
  Calendar as CalendarIcon, Key, LogOut, ChevronRight, Lock, BellRing, 
  ShieldCheck, MessageSquare, HelpCircle, MapPin, Ticket, Sparkles, 
  Music, Trophy, Compass, Smile, RotateCw, RefreshCw, CheckCircle2, Star,
  Cpu, Settings
} from 'lucide-react';
import { Property, getImageUrl } from '../types';
import { PrivacyPolicyModal } from '../components/PrivacyPolicyModal';
import { WeatherWidget } from '../components/WeatherWidget';
import { cn } from '../lib/utils';

import { LegalFooter } from '../components/LegalFooter';
import { fetchLiveEventsForProperty, EventItem } from '../data/events';

export const Home: React.FC = () => {
    const { user, loading, openUserSettings } = useAuth();
    const [properties, setProperties] = useState<Property[]>([]);
    const [isPrivacyOpen, setIsPrivacyOpen] = useState(false);
    const [activeTab, setActiveTab] = useState<'properties' | 'events'>('properties');
    const [refreshSeed, setRefreshSeed] = useState<number>(0);
    const [isRefreshingEvents, setIsRefreshingEvents] = useState<boolean>(false);
    const [lastRefreshedAt, setLastRefreshedAt] = useState<Date>(() => new Date());
    const [eventsList, setEventsList] = useState<EventItem[]>([]);
    const navigate = useNavigate();

    const isAdmin = Boolean(user && (user.role === 'admin' || isAdminEmail(user.email)));

    // Automatic Live Events Refresh: load verified events from today to +30 days on mount, tab switch, and manual refresh
    useEffect(() => {
        let isCancelled = false;
        const loadEvents = async () => {
            try {
                const res = await fetchLiveEventsForProperty({
                    propertyId: 'stonewall-villa',
                    propertyName: 'Stonewall Villa',
                    city: 'Atlanta',
                    state: 'GA',
                    lat: 33.6823,
                    lng: -84.5262,
                    forceRefresh: refreshSeed > 0,
                });
                if (!isCancelled) {
                    setLastRefreshedAt(res.refreshedAt);
                    setEventsList(res.events);
                }
            } catch (err) {
                console.warn('Could not load Home live events:', err);
            } finally {
                if (!isCancelled) {
                    setIsRefreshingEvents(false);
                }
            }
        };

        loadEvents();

        const interval = setInterval(loadEvents, 5 * 60 * 1000);
        const onFocus = () => {
            if (activeTab === 'events') loadEvents();
        };
        window.addEventListener('focus', onFocus);

        return () => {
            isCancelled = true;
            clearInterval(interval);
            window.removeEventListener('focus', onFocus);
        };
    }, [activeTab, refreshSeed]);

    const handleRefreshEvents = () => {
        setIsRefreshingEvents(true);
        setRefreshSeed(prev => prev + 1);
    };

    const startDateStr = lastRefreshedAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const endDate = new Date(lastRefreshedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
    const endDateStr = endDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    const checkOptInAndNavigate = (path: string) => {
        if (loading) return;
        if (!user) {
            handleSignIn();
            return;
        }
        if (path.startsWith('#')) {
            const el = document.querySelector(path);
            el?.scrollIntoView({ behavior: 'smooth' });
        } else {
            navigate(path);
        }
    };

    useEffect(() => {
        if (!db) return;
        const unsub = onSnapshot(query(collection(db, 'properties')), (snap) => {
            const allProperties = snap.docs.map(d => ({id: d.id, ...d.data() } as Property));
            const isTestProp = (p: Property) => {
                if (p.isTestProperty) return true;
                const nameLower = (p.name || '').toLowerCase();
                const idLower = (p.id || '').toLowerCase();
                return (
                    nameLower.includes('oceanview') ||
                    nameLower.includes('mountain retreat') ||
                    idLower === 'oceanview-paradise-villa' ||
                    idLower === 'mountain-retreat-cabin'
                );
            };
            setProperties(allProperties.filter(p => !isTestProp(p) || isAdmin));
        }, (error) => {
            console.error("Home properties snapshot error:", error);
        });
        return unsub;
    }, [user]);
    
    const handleSignIn = async () => {
        try {
            await signIn();
        } catch (error: any) {
            console.error("Sign in error:", error);
            if (error.code === 'auth/unauthorized-domain') {
                const domain = window.location.hostname;
                alert(`Authentication Error: Firebase does not trust this domain (${domain}).\n\nPlease go to Firebase Console -> Authentication -> Settings -> Authorized Domains and add:\n\n${domain}`);
            } else {
                alert(`Sign in failed: ${error.message}`);
            }
        }
    };

    const handleSignOut = async () => {
        try {
            await signOut();
            // Force a reload to clear any internal state and ensure a clean slate
            window.location.href = '/';
        } catch (error) {
            console.error("Sign out error:", error);
            window.location.reload();
        }
    };

    const getLinkDetails = (url: string) => {
        const isTicketmaster = url.toLowerCase().includes('ticketmaster.com');
        return {
            label: isTicketmaster ? 'Get Tickets on Ticketmaster' : 'Visit Event Website',
            isTicketmaster
        };
    };

    return (
        <div className="min-h-screen bg-white flex flex-col font-sans text-slate-900 pb-12 overflow-x-hidden">
            <header className="pt-6 px-6 max-w-7xl mx-auto w-full z-10 relative">
                <div className="flex flex-col sm:flex-row justify-between items-center gap-4 mb-6">
                    <div className="flex flex-col items-center sm:items-start gap-1 flex-shrink-0">
                        <Link to="/" className="flex items-center gap-2 sm:gap-3 hover:opacity-85 transition-opacity">
                            <div className="w-9 h-9 sm:w-10 sm:h-10 bg-indigo-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-indigo-200">
                                <CalendarIcon size={18} />
                            </div>
                            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-800">REALCal <span className="text-indigo-600">Bookings</span></h1>
                        </Link>
                        {user && <WeatherWidget />}
                    </div>
                    <div className="flex items-center gap-3 sm:gap-4 flex-wrap justify-center sm:justify-end w-full sm:w-auto">
                        {loading ? (
                            <div className="flex items-center gap-2 px-3 py-1.5 sm:px-4 sm:py-2 bg-slate-100 rounded-xl">
                                <div className="w-3.5 h-3.5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin"></div>
                                <span className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-widest">Verifying...</span>
                            </div>
                        ) : user ? (
                            <div className="flex items-center gap-1.5 sm:gap-3 flex-wrap justify-center sm:justify-end">
                                {(user.role === 'admin' || user.email === 'dlaniger.napm.consulting@gmail.com') && (
                                   <Link 
                                     to="/admin" 
                                     className="text-slate-600 hover:text-indigo-600 font-bold flex items-center gap-1 text-xs sm:text-sm transition-colors rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 hover:bg-slate-50"
                                     title="Admin Dashboard"
                                   >
                                       <Key size={15}/>
                                       <span className="hidden md:inline">Admin</span>
                                   </Link>
                                )}
                                <Link 
                                  to="/my-bookings" 
                                  className="text-slate-600 hover:text-indigo-600 font-bold flex items-center gap-1 text-xs sm:text-sm transition-colors rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 hover:bg-slate-50"
                                  title="My Bookings"
                                >
                                    <CalendarIcon size={15}/>
                                    <span className="hidden md:inline">My Bookings</span>
                                </Link>
                                {isAdmin && (
                                  <Link 
                                    to="/device-settings" 
                                    className="text-slate-600 hover:text-indigo-600 font-bold flex items-center gap-1.5 text-xs sm:text-sm transition-colors rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 hover:bg-slate-50"
                                    title="Device Settings & Firmware"
                                  >
                                      <Cpu size={15} className="text-indigo-600"/>
                                      <span className="hidden md:inline">Device Settings</span>
                                  </Link>
                                )}
                                <Link 
                                  to="/alerts-and-events"
                                  className="text-slate-600 hover:text-indigo-600 font-bold flex items-center gap-1.5 text-xs sm:text-sm transition-colors rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 hover:bg-slate-50"
                                  title="Upcoming Local Alerts and Events"
                                >
                                    <Compass size={15} className="text-indigo-600"/>
                                    <span>Alerts &amp; Events</span>
                                </Link>
                                <Link 
                                  to="/reviews" 
                                  className="text-slate-600 hover:text-indigo-600 font-bold flex items-center gap-1 text-xs sm:text-sm transition-colors rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 hover:bg-slate-50"
                                  title="Guest Reviews"
                                >
                                    <Star size={15} className="text-amber-500 fill-amber-500/30"/>
                                    <span className="hidden md:inline">Reviews</span>
                                </Link>
                                <Link 
                                  to="/faq" 
                                  className="text-slate-600 hover:text-indigo-600 font-bold flex items-center gap-1 text-xs sm:text-sm transition-colors rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 hover:bg-slate-50"
                                  title="Frequently Asked Questions"
                                >
                                    <HelpCircle size={15}/>
                                    <span className="hidden md:inline">FAQ</span>
                                </Link>
                                <Link 
                                  to="/opt-in" 
                                  className={cn(
                                    "font-bold flex items-center gap-1.5 text-xs sm:text-sm transition-all rounded-lg px-2 sm:px-3 py-1.5 sm:py-2",
                                    user?.tollFreeAccept 
                                      ? "text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100/80 border border-emerald-200/60 shadow-2xs" 
                                      : "text-slate-600 hover:text-indigo-600 hover:bg-slate-50"
                                  )}
                                  title={user?.tollFreeAccept ? "SMS Notifications Opted-In" : "Opt-in Preferences"}
                                >
                                    <MessageSquare size={15} className={user?.tollFreeAccept ? "text-emerald-600" : ""} />
                                    <span className="hidden md:inline">{user?.tollFreeAccept ? "Opted-in" : "Opt-in"}</span>
                                    {user?.tollFreeAccept && (
                                      <CheckCircle2 size={13} className="text-emerald-600 inline shrink-0" />
                                    )}
                                </Link>
                                <button
                                  type="button"
                                  onClick={openUserSettings}
                                  className="flex items-center gap-2 bg-white hover:bg-indigo-50/60 hover:border-indigo-300 transition-all py-1 pl-1 pr-2.5 sm:pr-3.5 rounded-full border border-slate-200 shadow-sm cursor-pointer"
                                  title={`User Settings • Inactivity auto-logoff: ${user.inactivityTimeoutMinutes} min`}
                                >
                                  {user.photoURL && <img src={user.photoURL} alt="Avatar" className="w-6 h-6 sm:w-8 sm:h-8 rounded-full" referrerPolicy="no-referrer" />}
                                  <div className="text-left hidden sm:block">
                                    <p className="font-semibold text-xs leading-none text-slate-800 truncate max-w-[80px]">{user.displayName ? user.displayName.split(' ')[0] : 'Guest'}</p>
                                    <p className="text-[9px] text-indigo-600 font-semibold leading-none mt-0.5 flex items-center gap-0.5">
                                      <Settings size={9} /> Settings ({user.inactivityTimeoutMinutes}m)
                                    </p>
                                  </div>
                                </button>
                                <button 
                                  onClick={handleSignOut} 
                                  className="text-slate-400 hover:text-red-500 transition-colors p-1.5 sm:p-2 bg-white rounded-full border border-slate-200 shadow-sm cursor-pointer"
                                  title="Logout"
                                >
                                   <LogOut size={15} />
                                </button>
                            </div>
                        ) : (
                            <div className="flex items-center gap-3 sm:gap-4">
                                <Link 
                                  to="/alerts-and-events"
                                  className="text-slate-500 hover:text-indigo-600 font-bold text-[10px] sm:text-xs uppercase tracking-widest transition-colors flex items-center gap-1"
                                >
                                    <Compass size={14} className="text-indigo-600"/> Alerts &amp; Events
                                </Link>
                                <Link to="/reviews" className="text-slate-500 hover:text-indigo-600 font-bold text-[10px] sm:text-xs uppercase tracking-widest transition-colors flex items-center gap-1"><Star size={14} className="text-amber-500 fill-amber-500/30"/> Reviews</Link> <Link to="/faq" className="text-slate-500 hover:text-indigo-600 font-bold text-[10px] sm:text-xs uppercase tracking-widest transition-colors flex items-center gap-1">
                                    <HelpCircle size={14}/> FAQ
                                </Link>
                                <Link to="/opt-in" className="text-slate-500 hover:text-indigo-600 font-bold text-[10px] sm:text-xs uppercase tracking-widest transition-colors">
                                    Opt-In Preview
                                </Link>
                                <button onClick={handleSignIn} className="px-4 py-2 sm:px-6 sm:py-2.5 bg-slate-900 text-white font-bold rounded-xl hover:bg-indigo-600 transition-colors text-xs sm:text-sm shadow-md">
                                    Login to Book
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </header>

            {/* Hero Section */}
            <section className="relative pt-20 pb-28 px-6 lg:pt-32 lg:pb-40 border-b border-slate-100">
                <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-indigo-50/50 via-white to-white -z-10 tracking-tight"></div>
                <div className="max-w-4xl mx-auto text-center">
                    <h1 className="text-5xl lg:text-7xl font-extrabold tracking-tight text-slate-900 mb-8 leading-tight">
                        Seamless bookings.<br/>
                        <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-600 to-blue-500">
                            Automated access.
                        </span>
                    </h1>
                    <p className="text-xl text-slate-500 mb-10 max-w-2xl mx-auto leading-relaxed">
                        Experience the ultimate property rental workflow. Select your dates, process payments securely, and receive smart lock access codes instantly out of the box.
                    </p>
                    <div className="flex justify-center gap-4">
                        {loading ? (
                            <div className="px-8 py-4 bg-slate-100 text-slate-400 font-bold rounded-xl flex items-center gap-3">
                                <div className="w-5 h-5 border-2 border-slate-300 border-t-slate-600 rounded-full animate-spin"></div>
                                Updating Session...
                            </div>
                        ) : (
                            <>
                                <button 
                                    onClick={() => {
                                        setActiveTab('properties');
                                        setTimeout(() => {
                                            const el = document.getElementById('main-content-tabs');
                                            el?.scrollIntoView({ behavior: 'smooth' });
                                        }, 100);
                                    }} 
                                    className="px-8 py-4 bg-indigo-600 text-white font-bold rounded-xl shadow-lg shadow-indigo-200 hover:bg-indigo-500 transition-colors transform hover:-translate-y-0.5 cursor-pointer"
                                >
                                    Browse Properties
                                </button>
                                <Link 
                                    to="/alerts-and-events"
                                    className="px-8 py-4 bg-indigo-50 text-indigo-700 font-bold rounded-xl border border-indigo-100 hover:bg-indigo-100 transition-colors transform hover:-translate-y-0.5 cursor-pointer flex items-center gap-2"
                                >
                                    <Compass size={18} className="text-indigo-600" />
                                    <span>🚨 Alerts &amp; Events Page</span>
                                </Link>
                            </>
                        )}
                    </div>
                </div>
            </section>

            {/* Features Section */}
            <section className="py-24 px-6 bg-white border-b border-slate-100">
                <div className="max-w-7xl mx-auto">
                    <div className="text-center mb-16">
                        <h2 className="text-3xl font-bold tracking-tight text-slate-900 leading-tight">Why Book With Us</h2>
                        <p className="text-lg text-slate-500 mt-4">Everything you need for a perfect stay, entirely automated.</p>
                    </div>
                    
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-12">
                        {/* Feature 1 */}
                        <div className="flex flex-col items-center text-center">
                            <div className="w-16 h-16 bg-indigo-50 text-indigo-600 rounded-2xl flex items-center justify-center mb-6 shadow-sm border border-indigo-100">
                                <CalendarIcon size={28} />
                            </div>
                            <h3 className="text-xl font-bold text-slate-900 mb-3">Live Availability</h3>
                            <p className="text-slate-500 flex-1 leading-relaxed">
                                Our dynamic calendar ensures you only see valid dates. Holiday pricing and weekend rates apply automatically, eliminating back-and-forth negotiations.
                            </p>
                        </div>
                        
                        {/* Feature 2 */}
                        <div className="flex flex-col items-center text-center">
                            <div className="w-16 h-16 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mb-6 shadow-sm border border-blue-100">
                                <Lock size={28} />
                            </div>
                            <h3 className="text-xl font-bold text-slate-900 mb-3">Smart Lock Access</h3>
                            <p className="text-slate-500 flex-1 leading-relaxed">
                                Upon confirmed payment, your personal access code is physically provisioned to the property's YAMIRY smart locks, valid exactly for the duration of your stay.
                            </p>
                        </div>
                      
                        {/* Feature 3 */}
                        <div className="flex flex-col items-center text-center">
                            <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center mb-6 shadow-sm border border-emerald-100">
                                <ShieldCheck size={28} />
                            </div>
                            <h3 className="text-xl font-bold text-slate-900 mb-3">Instant Confirmation</h3>
                            <p className="text-slate-500 flex-1 leading-relaxed">
                                Never wait for host approval. Our Stripe integration secures your dates instantly, delivering receipts and itineraries directly to your email in seconds.
                            </p>
                        </div>
                    </div>
                </div>
            </section>
            
            {/* Main Tabs Container */}
            <main id="main-content-tabs" className="flex-1 w-full max-w-7xl mx-auto px-6 pt-24 pb-12">
                <div className="flex flex-col sm:flex-row justify-between items-center gap-6 mb-12 border-b border-slate-100 pb-8">
                    <div>
                        <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">
                            {activeTab === 'properties' ? 'Featured Properties' : 'Upcoming Atlanta Events'}
                        </h2>
                        <p className="text-base text-slate-500 mt-2">
                            {activeTab === 'properties' 
                                ? 'Find your next perfect getaway with seamless, fully-automated access.' 
                                : `Top 20 curated events coming up in the next 30 days (${startDateStr} – ${endDateStr}) within 30 miles of Zip Code 30331.`
                            }
                        </p>
                    </div>

                    <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap">
                        {activeTab === 'events' && (
                            <>
                                <span className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 text-xs font-semibold border border-emerald-200/60 shadow-xs">
                                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span> Auto-Refreshed Live (Upcoming Events Only)
                                </span>
                                <button
                                    type="button"
                                    onClick={handleRefreshEvents}
                                    disabled={isRefreshingEvents}
                                    className="px-4 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-md hover:shadow-lg transition-all duration-200 cursor-pointer flex items-center gap-2 border border-indigo-500/30 disabled:opacity-75"
                                    title="Refresh curated Atlanta events for the next 30 days"
                                >
                                    <RotateCw size={15} className={cn("transition-transform", isRefreshingEvents && "animate-spin")} />
                                    <span>{isRefreshingEvents ? 'Refreshing...' : 'Refresh Events'}</span>
                                </button>
                            </>
                        )}

                        {/* Tab Selector */}
                        <div className="inline-flex p-1.5 bg-slate-100 rounded-2xl border border-slate-200 shadow-inner flex-shrink-0">
                            <button
                                onClick={() => setActiveTab('properties')}
                                className={`px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all duration-200 cursor-pointer flex items-center gap-2 ${
                                    activeTab === 'properties' 
                                        ? 'bg-white text-indigo-600 shadow-md' 
                                        : 'text-slate-500 hover:text-slate-800'
                                }`}
                            >
                                🏡 Properties
                            </button>
                            <button
                                onClick={() => setActiveTab('events')}
                                className={`px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all duration-200 cursor-pointer flex items-center gap-2 ${
                                    activeTab === 'events' 
                                        ? 'bg-white text-indigo-600 shadow-md' 
                                        : 'text-slate-500 hover:text-slate-800'
                                }`}
                            >
                                📅 Events Tab
                            </button>
                        </div>
                    </div>
                </div>

                {/* Dedicated Alerts and Events Hub Banner */}
                <div className="mb-10 p-5 rounded-3xl bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-5 border border-indigo-500/20">
                    <div className="flex items-center gap-4">
                        <div className="w-12 h-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300 shrink-0 shadow-inner">
                            <Compass size={24} />
                        </div>
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <h3 className="text-base sm:text-lg font-bold text-white">
                                    Alerts and Events Page Hub
                                </h3>
                                <span className="text-[10px] uppercase font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 px-2 py-0.5 rounded-full">
                                    Live Weather &amp; Outage Monitor
                                </span>
                            </div>
                            <p className="text-xs sm:text-sm text-slate-300 mt-1 max-w-2xl leading-relaxed">
                                Select any property to view real-time weather conditions, mobile &amp; internet service outage status, and verified local Atlanta &amp; regional events.
                            </p>
                        </div>
                    </div>
                    <Link
                        to="/alerts-and-events"
                        className="px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs sm:text-sm transition-all shadow-md flex items-center gap-2 shrink-0 self-start md:self-center"
                    >
                        <span>Open Alerts &amp; Events Page</span> &rarr;
                    </Link>
                </div>

                {activeTab === 'properties' ? (
                    properties.length === 0 ? (
                        <div className="text-center p-12 bg-slate-50 rounded-3xl border border-slate-200 border-dashed text-slate-500">
                            No properties available yet. Check back soon.
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 animate-in fade-in duration-300">
                            {properties.map(p => (
                                <div key={p.id} className="bg-white rounded-3xl overflow-hidden border border-slate-200 shadow-sm group cursor-pointer hover:shadow-xl hover:border-indigo-200 transition-all hover:-translate-y-1 block" onClick={() => checkOptInAndNavigate(`/property/${p.id}`)}>
                                    <div className="h-64 relative overflow-hidden bg-slate-100 flex items-center justify-center">
                                        {p.images && p.images.length > 0 ? (
                                           <img src={getImageUrl(p.images[0])} className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-700 ease-out" />
                                        ) : (
                                           <div className="w-full h-full flex items-center justify-center text-slate-400">No images</div>
                                        )}
                                        {p.isTestProperty && (
                                            <div className="absolute top-4 right-4 bg-amber-500 text-white text-[10px] uppercase tracking-widest font-bold px-3 py-1 rounded-full shadow-md z-10">
                                                Test Property
                                            </div>
                                        )}
                                        <div className="absolute inset-0 bg-gradient-to-t from-slate-900/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300"></div>
                                    </div>
                                    <div className="p-6">
                                       <h3 className="text-2xl font-bold mb-2 text-slate-900 group-hover:text-indigo-600 transition-colors tracking-tight">{p.name}</h3>
                                       <p className="text-slate-500 line-clamp-2 text-base leading-relaxed mb-6">{p.description}</p>
                                       <div className="pt-4 border-t border-slate-100 flex justify-between items-center">
                                           <span className="text-xs font-bold uppercase tracking-wider text-slate-400">{p.images?.length || 0} Photos</span>
                                           <span className="text-sm font-bold text-indigo-600 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                                               Check Rates <ChevronRight size={16}/>
                                           </span>
                                       </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )
                ) : (
                    <div className="space-y-16 animate-in fade-in duration-300">
                        {/* Summary Block */}
                        <div className="bg-gradient-to-br from-indigo-50 to-blue-50/50 rounded-3xl p-6 sm:p-8 border border-indigo-100/80 flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
                            <div>
                                <div className="flex items-center gap-3 flex-wrap">
                                    <h3 className="text-lg font-bold text-indigo-900 flex items-center gap-2">
                                        <Sparkles size={18} className="text-indigo-500" /> Curated Hotspots Nearby
                                    </h3>
                                    <span className="text-[11px] font-bold bg-indigo-100 text-indigo-800 px-3 py-1 rounded-full border border-indigo-200/80 shadow-xs">
                                        Next 30 Days ({startDateStr} – {endDateStr})
                                    </span>
                                </div>
                                <p className="text-slate-600 text-sm mt-2 max-w-2xl leading-relaxed">
                                    Make the most of your stay! All highlighted venues are chosen specifically for their stellar local ratings, proximity to your rental (under 30 miles), and seasonal relevance.
                                </p>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                                <button
                                    type="button"
                                    onClick={handleRefreshEvents}
                                    disabled={isRefreshingEvents}
                                    className="bg-white hover:bg-indigo-50 active:bg-indigo-100 text-indigo-700 border border-indigo-200/80 px-4 py-2.5 rounded-2xl font-bold text-xs sm:text-sm shadow-sm hover:shadow transition-all flex items-center gap-2 cursor-pointer disabled:opacity-60"
                                    title="Refresh Highlights"
                                >
                                    <RotateCw size={15} className={cn("text-indigo-600", isRefreshingEvents && "animate-spin")} />
                                    <span>{isRefreshingEvents ? 'Updating...' : 'Refresh Highlights'}</span>
                                </button>
                                <div className="bg-white/90 backdrop-blur px-5 py-2.5 rounded-2xl border border-indigo-100 text-center flex-shrink-0 shadow-sm">
                                    <span className="block text-xl font-extrabold text-indigo-600">{eventsList.length}</span>
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Highlights</span>
                                </div>
                            </div>
                        </div>

                        {/* 1. SPORTING EVENTS */}
                        <div>
                            <div className="flex items-center gap-3 mb-6 border-b border-slate-100 pb-3">
                                <div className="w-10 h-10 bg-amber-50 text-amber-600 rounded-xl flex items-center justify-center border border-amber-100/55">
                                    <Trophy size={20} />
                                </div>
                                <div>
                                    <h3 className="text-xl font-bold text-slate-800">Sporting Events</h3>
                                    <p className="text-xs text-slate-400 mt-0.5">Atlanta Braves, Dream, Falcons &amp; Hawks home games, stadium tours &amp; collegiate matchups</p>
                                </div>
                                <span className="ml-auto text-xs bg-amber-50 text-amber-700 px-3 py-1 rounded-full font-bold">
                                    {eventsList.filter(e => e.category === 'Sporting Events').length} Matches
                                </span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                {eventsList.filter(e => e.category === 'Sporting Events').map(event => (
                                    <div key={event.id} className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm hover:shadow-md transition-all hover:border-indigo-150 flex flex-col justify-between h-full">
                                        <div>
                                            <div className="flex justify-between items-start gap-2 mb-3">
                                                <span className="text-[10px] font-extrabold uppercase tracking-wider bg-slate-100 text-slate-500 px-2 py-1 rounded-md">
                                                    📍 {event.venue}
                                                </span>
                                                <span className="text-xs font-semibold text-indigo-600 flex items-center gap-1 bg-indigo-50 px-2.5 py-1 rounded-full whitespace-nowrap">
                                                    <MapPin size={12} /> {event.distance}
                                                </span>
                                            </div>
                                            <h4 className="text-base sm:text-lg font-bold text-slate-850 tracking-tight mb-2">
                                                {event.title}
                                            </h4>
                                            <p className="text-xs sm:text-sm text-indigo-600 font-semibold flex items-center gap-1.5 mb-3">
                                                <CalendarIcon size={14} /> {event.date}
                                            </p>
                                            <p className="text-xs sm:text-sm text-slate-500 leading-relaxed mb-5">
                                                {event.description}
                                            </p>
                                        </div>
                                        <div className="pt-4 border-t border-slate-100 mt-auto">
                                            <a 
                                                href={event.ticketUrl} 
                                                target="_blank" 
                                                rel="noopener noreferrer" 
                                                className="w-full bg-slate-900 hover:bg-indigo-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-colors group shadow-sm"
                                            >
                                                {getLinkDetails(event.ticketUrl).isTicketmaster ? (
                                                    <Ticket size={14} className="group-hover:rotate-12 transition-transform" />
                                                ) : (
                                                    <Compass size={14} className="group-hover:rotate-12 transition-transform" />
                                                )}
                                                <span>{getLinkDetails(event.ticketUrl).label}</span>
                                            </a>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* 2. NIGHT LIFE ENTERTAINMENTS */}
                        <div>
                            <div className="flex items-center gap-3 mb-6 border-b border-slate-100 pb-3">
                                <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center border border-indigo-100/55">
                                    <Music size={20} />
                                </div>
                                <div>
                                    <h3 className="text-xl font-bold text-slate-800">Night Life Entertainments</h3>
                                    <p className="text-xs text-slate-400 mt-0.5">Live music concerts, lounge sessions, and theater productions</p>
                                </div>
                                <span className="ml-auto text-xs bg-indigo-50 text-indigo-700 px-3 py-1 rounded-full font-bold">
                                    {eventsList.filter(e => e.category === 'Night Life Entertainments').length} Shows
                                </span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                {eventsList.filter(e => e.category === 'Night Life Entertainments').map(event => (
                                    <div key={event.id} className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm hover:shadow-md transition-all hover:border-indigo-150 flex flex-col justify-between h-full">
                                        <div>
                                            <div className="flex justify-between items-start gap-2 mb-3">
                                                <span className="text-[10px] font-extrabold uppercase tracking-wider bg-slate-100 text-slate-500 px-2 py-1 rounded-md">
                                                    📍 {event.venue}
                                                </span>
                                                <span className="text-xs font-semibold text-indigo-600 flex items-center gap-1 bg-indigo-50 px-2.5 py-1 rounded-full whitespace-nowrap">
                                                    <MapPin size={12} /> {event.distance}
                                                </span>
                                            </div>
                                            <h4 className="text-base sm:text-lg font-bold text-slate-850 tracking-tight mb-2">
                                                {event.title}
                                            </h4>
                                            <p className="text-xs sm:text-sm text-indigo-600 font-semibold flex items-center gap-1.5 mb-3">
                                                <CalendarIcon size={14} /> {event.date}
                                            </p>
                                            <p className="text-xs sm:text-sm text-slate-500 leading-relaxed mb-5">
                                                {event.description}
                                            </p>
                                        </div>
                                        <div className="pt-4 border-t border-slate-100 mt-auto">
                                            <a 
                                                href={event.ticketUrl} 
                                                target="_blank" 
                                                rel="noopener noreferrer" 
                                                className="w-full bg-slate-900 hover:bg-indigo-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-colors group shadow-sm"
                                            >
                                                {getLinkDetails(event.ticketUrl).isTicketmaster ? (
                                                    <Ticket size={14} className="group-hover:rotate-12 transition-transform" />
                                                ) : (
                                                    <Compass size={14} className="group-hover:rotate-12 transition-transform" />
                                                )}
                                                <span>{getLinkDetails(event.ticketUrl).label}</span>
                                            </a>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* 3. FAMILY */}
                        <div>
                            <div className="flex items-center gap-3 mb-6 border-b border-slate-100 pb-3">
                                <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center border border-emerald-100/55">
                                    <Compass size={20} />
                                </div>
                                <div>
                                    <h3 className="text-xl font-bold text-slate-800">Family</h3>
                                    <p className="text-xs text-slate-400 mt-0.5">Festivals, museum exhibitions, and sightseeing spots for all ages</p>
                                </div>
                                <span className="ml-auto text-xs bg-emerald-50 text-emerald-700 px-3 py-1 rounded-full font-bold">
                                    {eventsList.filter(e => e.category === 'Family').length} Exhibits
                                </span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                {eventsList.filter(e => e.category === 'Family').map(event => (
                                    <div key={event.id} className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm hover:shadow-md transition-all hover:border-indigo-150 flex flex-col justify-between h-full">
                                        <div>
                                            <div className="flex justify-between items-start gap-2 mb-3">
                                                <span className="text-[10px] font-extrabold uppercase tracking-wider bg-slate-100 text-slate-500 px-2 py-1 rounded-md">
                                                    📍 {event.venue}
                                                </span>
                                                <span className="text-xs font-semibold text-indigo-600 flex items-center gap-1 bg-indigo-50 px-2.5 py-1 rounded-full whitespace-nowrap">
                                                    <MapPin size={12} /> {event.distance}
                                                </span>
                                            </div>
                                            <h4 className="text-base sm:text-lg font-bold text-slate-850 tracking-tight mb-2">
                                                {event.title}
                                            </h4>
                                            <p className="text-xs sm:text-sm text-indigo-600 font-semibold flex items-center gap-1.5 mb-3">
                                                <CalendarIcon size={14} /> {event.date}
                                            </p>
                                            <p className="text-xs sm:text-sm text-slate-500 leading-relaxed mb-5">
                                                {event.description}
                                            </p>
                                        </div>
                                        <div className="pt-4 border-t border-slate-100 mt-auto">
                                            <a 
                                                href={event.ticketUrl} 
                                                target="_blank" 
                                                rel="noopener noreferrer" 
                                                className="w-full bg-slate-900 hover:bg-indigo-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-colors group shadow-sm"
                                            >
                                                {getLinkDetails(event.ticketUrl).isTicketmaster ? (
                                                    <Ticket size={14} className="group-hover:rotate-12 transition-transform" />
                                                ) : (
                                                    <Compass size={14} className="group-hover:rotate-12 transition-transform" />
                                                )}
                                                <span>{getLinkDetails(event.ticketUrl).label}</span>
                                            </a>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* 4. KIDS */}
                        <div>
                            <div className="flex items-center gap-3 mb-6 border-b border-slate-100 pb-3">
                                <div className="w-10 h-10 bg-pink-50 text-pink-600 rounded-xl flex items-center justify-center border border-pink-100/55">
                                    <Smile size={20} />
                                </div>
                                <div>
                                    <h3 className="text-xl font-bold text-slate-800">Kids</h3>
                                    <p className="text-xs text-slate-400 mt-0.5">Immersive aquariums, zoo safaris, and kids play centers</p>
                                </div>
                                <span className="ml-auto text-xs bg-pink-50 text-pink-700 px-3 py-1 rounded-full font-bold">
                                    {eventsList.filter(e => e.category === 'Kids').length} Spots
                                </span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                {eventsList.filter(e => e.category === 'Kids').map(event => (
                                    <div key={event.id} className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm hover:shadow-md transition-all hover:border-indigo-150 flex flex-col justify-between h-full">
                                        <div>
                                            <div className="flex justify-between items-start gap-2 mb-3">
                                                <span className="text-[10px] font-extrabold uppercase tracking-wider bg-slate-100 text-slate-500 px-2 py-1 rounded-md">
                                                    📍 {event.venue}
                                                </span>
                                                <span className="text-xs font-semibold text-indigo-600 flex items-center gap-1 bg-indigo-50 px-2.5 py-1 rounded-full whitespace-nowrap">
                                                    <MapPin size={12} /> {event.distance}
                                                </span>
                                            </div>
                                            <h4 className="text-base sm:text-lg font-bold text-slate-850 tracking-tight mb-2">
                                                {event.title}
                                            </h4>
                                            <p className="text-xs sm:text-sm text-indigo-600 font-semibold flex items-center gap-1.5 mb-3">
                                                <CalendarIcon size={14} /> {event.date}
                                            </p>
                                            <p className="text-xs sm:text-sm text-slate-500 leading-relaxed mb-5">
                                                {event.description}
                                            </p>
                                        </div>
                                        <div className="pt-4 border-t border-slate-100 mt-auto">
                                            <a 
                                                href={event.ticketUrl} 
                                                target="_blank" 
                                                rel="noopener noreferrer" 
                                                className="w-full bg-slate-900 hover:bg-indigo-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-colors group shadow-sm"
                                            >
                                                {getLinkDetails(event.ticketUrl).isTicketmaster ? (
                                                    <Ticket size={14} className="group-hover:rotate-12 transition-transform" />
                                                ) : (
                                                    <Compass size={14} className="group-hover:rotate-12 transition-transform" />
                                                )}
                                                <span>{getLinkDetails(event.ticketUrl).label}</span>
                                            </a>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                )}
            </main>

            <LegalFooter />

            <PrivacyPolicyModal isOpen={isPrivacyOpen} onClose={() => setIsPrivacyOpen(false)} />
        </div>
    );
}
