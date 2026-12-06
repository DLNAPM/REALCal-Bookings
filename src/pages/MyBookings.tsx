import React, { useEffect, useState } from 'react';
import { useAuth, isAdminEmail } from '../contexts/AuthContext';
import { db } from '../lib/firebase';
import { YamiryLockGuide } from '../components/YamiryLockGuide';
import { collection, query, where, getDocs, doc, updateDoc, getDoc, serverTimestamp, deleteDoc, setDoc } from 'firebase/firestore';
import { Booking, Property, getImageUrl } from '../types';
import { useNavigate, Link } from 'react-router-dom';
import { ChevronLeft, Calendar as CalendarIcon, XCircle, CheckCircle, CheckCircle2, Lock, Home, MapPin, Edit3, X, Trash2, Printer, CreditCard, Loader2, AlertCircle, ArrowUpDown, Receipt, Star, MessageSquare, Cpu, Settings } from 'lucide-react';
import { parseISO, differenceInHours } from 'date-fns';
import { Calendar } from '../components/Calendar';
import { LegalFooter } from '../components/LegalFooter';
import { AdminBookings } from '../components/AdminBookings';

export const getBookingPriceBreakdown = (booking: any, globalSettings: any) => {
  if (booking.priceDetails) {
    return booking.priceDetails;
  }
  
  // Reconstruct high-fidelity estimated breakdown if not saved
  const checkIn = new Date(booking.checkIn);
  const checkOut = new Date(booking.checkOut);
  const nights = Math.max(1, Math.round((checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60 * 24)));
  
  const cleaningFee = globalSettings?.cleaningFee || 100;
  const sameDayModificationFee = booking.sameDayModificationFee || 0;
  
  // Since we have booking.totalPrice (in cents), we know:
  // totalPriceInDollars = (baseTotal + cleaningFee + sameDayModificationFee - discount) * 1.12
  const totalInDollars = booking.totalPrice / 100;
  
  let estimatedBase = Math.round((totalInDollars / 1.12) - cleaningFee - sameDayModificationFee);
  if (estimatedBase <= 0) {
    estimatedBase = totalInDollars - cleaningFee;
    if (estimatedBase < 0) estimatedBase = 0;
  }
  
  let discount = 0;
  if (nights >= 7) {
    discount = estimatedBase * 0.1;
  }
  
  const subtotal = estimatedBase + cleaningFee - discount + sameDayModificationFee;
  const taxes = subtotal * 0.12;
  
  return {
    nights,
    baseTotal: estimatedBase,
    cleaningFee,
    discount,
    taxes,
    sameDayModificationFee,
    grandTotal: subtotal + taxes
  };
};

export const formatBookedDateTime = (createdAt: any) => {
  if (!createdAt) return 'N/A';
  try {
    let date: Date;
    if (typeof createdAt.toDate === 'function') {
      date = createdAt.toDate();
    } else if (createdAt.seconds) {
      date = new Date(createdAt.seconds * 1000);
    } else if (typeof createdAt.toMillis === 'function') {
      date = new Date(createdAt.toMillis());
    } else {
      date = new Date(createdAt);
    }
    
    if (isNaN(date.getTime())) return 'N/A';
    
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  } catch (e) {
    return 'N/A';
  }
};



export const MyBookings: React.FC = () => {
    const { user, loading, openUserSettings } = useAuth();
    const navigate = useNavigate();
    const [bookings, setBookings] = useState<(Booking & { propertyName?: string; propertyImage?: string; property?: Property | null })[]>([]);
    const [filter, setFilter] = useState<'active' | 'checked-out' | 'cancelled'>('active');
    const [fetching, setFetching] = useState(true);
    const [editingBooking, setEditingBooking] = useState<(Booking & { propertyName?: string; propertyImage?: string; property?: Property | null }) | null>(null);
    const [globalSettings, setGlobalSettings] = useState<any>(null);
    const [checkoutTargetBooking, setCheckoutTargetBooking] = useState<(Booking & { propertyName?: string; propertyImage?: string; property?: Property | null }) | null>(null);
    const [checkoutProcessing, setCheckoutProcessing] = useState(false);
    const [checkinProcessing, setCheckinProcessing] = useState(false);
    const [stripeRedirectUrl, setStripeRedirectUrl] = useState<string | null>(null);

    const [adminSortOrder, setAdminSortOrder] = useState<'asc' | 'desc'>('desc');
    const [selectedAdminBooking, setSelectedAdminBooking] = useState<(Booking & { propertyName?: string; propertyImage?: string; property?: Property | null }) | null>(null);

    const [isProcessingRenewal, setIsProcessingRenewal] = useState<string | null>(null);

    const handleUpdateRenewalDecision = async (bookingId: string, decision: 'yes' | 'no') => {
        try {
            setBookings(prev => prev.map(b => b.id === bookingId ? { ...b, renewalDecision: decision } : b));
            const docRef = doc(db, 'bookings', bookingId);
            await updateDoc(docRef, {
                renewalDecision: decision,
                updatedAt: new Date().toISOString()
            });
        } catch (err: any) {
            console.error('Error updating renewal decision:', err);
            alert('Failed to save renewal choice. Please try again.');
        }
    };

    const handleExecuteRenewalPayment = async (
        booking: Booking,
        newCheckIn: string,
        newCheckOut: string,
        renewalGrandTotal: number,
        stayDays: number
    ) => {
        setIsProcessingRenewal(booking.id);
        try {
            const response = await fetch('/api/create-renewal-checkout-session', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    bookingId: booking.id,
                    newCheckIn,
                    newCheckOut,
                    stayDays,
                    renewalGrandTotal
                })
            });

            const data = await response.json();
            if (!response.ok) {
                throw new Error(data.error || 'Failed to initialize renewal payment session.');
            }

            if (data.url) {
                if (data.isMock) {
                    const docRef = doc(db, 'bookings', booking.id);
                    const currentTotalCents = booking.totalPrice || 0;
                    const newTotalCents = currentTotalCents + Math.round(renewalGrandTotal * 100);

                    await updateDoc(docRef, {
                        checkOut: newCheckOut,
                        renewalDecision: 'renewed',
                        totalPrice: newTotalCents,
                        updatedAt: new Date().toISOString()
                    });

                    setBookings(prev => prev.map(b => b.id === booking.id ? {
                        ...b,
                        checkOut: newCheckOut,
                        renewalDecision: 'renewed',
                        totalPrice: newTotalCents
                    } : b));

                    alert(`🎉 Success! Your stay has been renewed for another ${stayDays} days until ${newCheckOut}.`);
                } else {
                    window.location.href = data.url;
                }
            } else {
                throw new Error('No checkout URL returned.');
            }
        } catch (err: any) {
            console.error('Error starting renewal payment:', err);
            alert('Error initiating renewal payment: ' + err.message);
        } finally {
            setIsProcessingRenewal(null);
        }
    };

    useEffect(() => {
        const handleUrlCallback = async () => {
            const params = new URLSearchParams(window.location.search);
            if (params.get('checkout') === 'renewal_success') {
                const bookingId = params.get('bookingId');
                const newCheckOut = params.get('newCheckOut');
                const amountDollars = Number(params.get('amount') || '0');
                const stayDaysStr = params.get('stayDays') || '';

                if (bookingId && newCheckOut) {
                    const docRef = doc(db, 'bookings', bookingId);
                    const docSnap = await getDoc(docRef);
                    if (docSnap.exists()) {
                        const currentData = docSnap.data();
                        const currentTotalCents = currentData.totalPrice || 0;
                        const newTotalCents = currentTotalCents + Math.round(amountDollars * 100);

                        await updateDoc(docRef, {
                            checkOut: newCheckOut,
                            renewalDecision: 'renewed',
                            totalPrice: newTotalCents,
                            updatedAt: new Date().toISOString()
                        });

                        alert(`🎉 Success! Stay renewed for ${stayDaysStr ? stayDaysStr + ' days ' : ''}until ${newCheckOut}.`);
                        window.history.replaceState({}, document.title, window.location.pathname);
                        window.location.reload();
                    }
                }
            } else if (params.get('checkout') === 'lease_renewal_success') {
                alert('🎉 Success! Your month-to-month lease payment and extension have been confirmed.');
                window.history.replaceState({}, document.title, window.location.pathname);
            } else if (params.get('checkout') === 'success') {
                const bookingId = params.get('bookingId');
                const newCheckIn = params.get('newCheckIn');
                const newCheckOut = params.get('newCheckOut');
                const amount = Number(params.get('amount') || '0');
                
                let priceDetails = {};
                try {
                    priceDetails = JSON.parse(decodeURIComponent(params.get('priceDetails') || '{}'));
                } catch (e) {
                    console.error("Failed to parse price details from URL");
                }
                
                let selectedBedrooms = [];
                try {
                    selectedBedrooms = JSON.parse(decodeURIComponent(params.get('selectedBedrooms') || '[]'));
                } catch (e) {
                    console.error("Failed to parse selected bedrooms from URL");
                }
                
                const rentalMode = params.get('rentalMode') as 'entire' | 'room' || 'entire';

                if (bookingId && newCheckIn && newCheckOut) {
                    const docSnap = await getDoc(doc(db, 'bookings', bookingId));
                    if (docSnap.exists()) {
                        const currentData = docSnap.data();
                        if (currentData.checkIn === newCheckIn && currentData.checkOut === newCheckOut) {
                            window.history.replaceState({}, document.title, window.location.pathname);
                            return;
                        }
                    }
                    
                    const oldTotal = docSnap.exists() ? docSnap.data().totalPrice || 0 : 0;
                    const newTotal = oldTotal + amount;

                    await finalizeBookingUpdateOnRedirect(
                        bookingId,
                        newCheckIn,
                        newCheckOut,
                        newTotal,
                        selectedBedrooms,
                        rentalMode,
                        priceDetails
                    );
                }
            }
        };

        if (user) {
            handleUrlCallback();
        }
    }, [user]);

    useEffect(() => {
        if (!user) {
            if (!loading) navigate('/');
            return;
        }
        
        getDoc(doc(db, 'global_settings', 'settings')).then(snap => {
            if (snap.exists()) setGlobalSettings(snap.data());
        });

        const fetchBookings = async () => {
            setFetching(true);
            try {
                let fetchedBookings: Booking[] = [];
                if (user.role === 'admin') {
                    const snap = await getDocs(collection(db, 'bookings'));
                    fetchedBookings = snap.docs.map(d => ({ id: d.id, ...d.data() } as Booking));
                } else {
                    const q1 = query(collection(db, 'bookings'), where('userId', '==', user.uid));
                    const snap1 = await getDocs(q1);
                    fetchedBookings = snap1.docs.map(d => ({ id: d.id, ...d.data() } as Booking));

                    if (user.email) {
                        const q2 = query(collection(db, 'bookings'), where('guestEmail', '==', user.email));
                        const snap2 = await getDocs(q2);
                        const list2 = snap2.docs.map(d => ({ id: d.id, ...d.data() } as Booking));
                        const existingIds = new Set(fetchedBookings.map(b => b.id));
                        list2.forEach(b => {
                            if (!existingIds.has(b.id)) {
                                fetchedBookings.push(b);
                            }
                        });
                    }
                }

                // Filter out bookings with 'pending_payment' status to avoid showing incomplete checkout attempts
                fetchedBookings = fetchedBookings.filter(b => b.status !== 'pending_payment');

                const activeBookings = user.role === 'admin' ? fetchedBookings : fetchedBookings.filter(b => !b.deletedByGuest);                
                
                // Enhance with property details
                const enhanced = await Promise.all(activeBookings.map(async (b) => {
                    let propertyName = "Unknown Property";
                    let propertyImage = "";
                    let property: Property | null = null;
                    try {
                       const pSnap = await getDoc(doc(db, 'properties', b.propertyId));
                       if (pSnap.exists()) {
                           const pData = pSnap.data() as Property;
                           property = { id: pSnap.id, ...pData };
                           propertyName = pData.name;
                           if (pData.images && pData.images.length > 0) {
                               propertyImage = getImageUrl(pData.images[0]);
                           }
                       }
                    } catch (e) {}
                    return { ...b, propertyName, propertyImage, property };
                }));

                // Sort bookings from least to greatest by Check-in Date (ascending chronological)
                enhanced.sort((a, b) => {
                    return a.checkIn.localeCompare(b.checkIn);
                });

                setBookings(enhanced);

                // Auto-scroll to extension renewal notice if linked from 5-day reminder email/sms
                const urlParams = new URLSearchParams(window.location.search);
                const targetExtendId = urlParams.get('extendStay') || urlParams.get('extendBookingId');
                if (targetExtendId) {
                    setTimeout(() => {
                        const targetCard = document.getElementById(`invoice-renewal-notice-${targetExtendId}`);
                        if (targetCard) {
                            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            targetCard.classList.add('ring-4', 'ring-indigo-400');
                            setTimeout(() => targetCard.classList.remove('ring-4', 'ring-indigo-400'), 4000);
                        }
                    }, 500);
                }
            } catch (err) {
                console.error("Failed to load bookings:", err);
            }
            setFetching(false);
        };

        fetchBookings();
    }, [user, loading, navigate]);

    const executeCheckout = async (bookingId: string) => {
        setCheckoutProcessing(true);
        try {
            const res = await fetch('/api/checkout-booking', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bookingId })
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || "Failed to complete electronic check-out.");
            }
            
            // Success! Update local listings state
            setBookings(prev => prev.map(b => b.id === bookingId ? { 
                ...b, 
                checkedOut: true,
                checkedOutAt: data.checkedOutAt,
                lateCheckoutFee: data.lateCheckoutFee,
                overdueHours: data.overdueHours
            } : b));

            alert("Check-out Completed! Thank you for staying with us. A confirmation email/SMS has been sent.");
            setCheckoutTargetBooking(null);
        } catch (err: any) {
            alert(err.message);
        } finally {
            setCheckoutProcessing(false);
        }
    };

    const executeCheckin = async (bookingId: string) => {
        setCheckinProcessing(true);
        try {
            const res = await fetch('/api/checkin-booking', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bookingId })
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || "Failed to complete electronic check-in.");
            }
            
            // Success! Update local listings state
            setBookings(prev => prev.map(b => b.id === bookingId ? { 
                ...b, 
                checkedIn: true,
                checkedInAt: data.checkedInAt
            } : b));

            alert("Check-in completed successfully! Welcome to your property. A confirmation email and SMS with code details has been sent.");
        } catch (err: any) {
            alert(err.message);
        } finally {
            setCheckinProcessing(false);
        }
    };

    const handleCancel = async (booking: Booking & { propertyName?: string; propertyImage?: string }) => {
        const now = new Date();
        const checkIn = parseISO(booking.checkIn);
        const checkOut = parseISO(booking.checkOut);
        const hoursUntilCheckIn = differenceInHours(checkIn, now);
        
        let freeCancelHoursBefore = 48; // Global Default fallback
        let lateCancelFeePercent = 100; // Global Default fallback (no refund if cancelled < 48h)
        const tripDays = Math.max(1, Math.round((checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60 * 24)));

        if (globalSettings?.cancellationRules && globalSettings.cancellationRules.length > 0) {
            // Find the correct rule matching the length of stay, preferring rules for longer stays first
            const sortedRules = [...globalSettings.cancellationRules].sort((a,b) => b.minBookingDays - a.minBookingDays);
            const appliedRule = sortedRules.find((r: any) => tripDays >= r.minBookingDays);
            if (appliedRule) {
                freeCancelHoursBefore = appliedRule.freeCancelHoursBefore;
                lateCancelFeePercent = appliedRule.lateCancelFeePercent;
            }
        }

        let isLateCancellation = hoursUntilCheckIn < freeCancelHoursBefore;
        let cancellationFee = 0;
        
        if (isLateCancellation) {
            cancellationFee = Math.round(booking.totalPrice * (lateCancelFeePercent / 100));
            
            const feeString = `$${(cancellationFee / 100).toFixed(2)}`;
            const message = `WARNING: You are cancelling within the ${freeCancelHoursBefore}-hour late cancellation period.\n\n` +
                            `The Late Cancellation Fee for this booking would be: ${feeString}.\n\n` +
                            `Are you absolutely sure you want to cancel this booking and accept the late cancellation fee of ${feeString}?`;
            
            const proceed = window.confirm(message);
            if (!proceed) return;
        } else {
            const proceed = window.confirm(`You are within the free cancellation window.\nNo fee will be charged to cancel this booking.\n\nAre you sure you want to cancel?`);
            if (!proceed) return;
        }

        try {
            // Handle Refund if payment exists
            const refundAmount = booking.totalPrice - cancellationFee;
            if (refundAmount > 0 && booking.paymentIntentId) {
                try {
                    const refundRes = await fetch('/api/refund-payment', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            paymentIntentId: booking.paymentIntentId,
                            amount: refundAmount
                        })
                    });

                    if (!refundRes.ok) {
                        const errData = await refundRes.json();
                        throw new Error(errData.error || "Refund failed");
                    }
                    console.log(`[MyBookings] Successfully refunded $${(refundAmount / 100).toFixed(2)} for cancellation`);
                } catch (refundErr: any) {
                    console.error("[MyBookings] Cancellation refund error:", refundErr);
                    // We alert but still allow cancellation if they clicked yes to the fee? 
                    // Actually, if the refund fails but they expect a refund, we should probably warn them.
                    alert(`Refund failed: ${refundErr.message}. The booking was NOT yet cancelled. Please contact support if this persists.`);
                    return;
                }
            }

            await updateDoc(doc(db, 'bookings', booking.id), {
                status: 'cancelled',
                cancellationFee: cancellationFee,
                updatedAt: serverTimestamp()
            });

            // Remove associated maintenance blackout
            try {
                const rooms = booking.selectedBedrooms || (booking.selectedBedroom ? [booking.selectedBedroom] : []);
                if (rooms.length > 0) {
                    for (const room of rooms) {
                        await deleteDoc(doc(db, 'blackout_dates', `maint-${booking.id}-${room.roomNumber}`));
                    }
                } else {
                    await deleteDoc(doc(db, 'blackout_dates', `maint-${booking.id}`));
                }
                console.log(`[MyBookings] Maintenance blackout(s) removed for booking ${booking.id}`);
            } catch (blackoutErr) {
                console.warn("Failed to remove maintenance blackout on cancellation", blackoutErr);
            }
            
            // Notify managers about cancellation
            try {
                const managersSnap = await getDocs(query(collection(db, 'property_managers'), where('enabled', '==', true)));
                const managers = managersSnap.docs.map(d => d.data());

                const propSnap = await getDoc(doc(db, 'properties', booking.propertyId));
                const isTestProperty = propSnap.exists() && propSnap.data().isTestProperty;

                const rooms = booking.selectedBedrooms || (booking.selectedBedroom ? [booking.selectedBedroom] : []);

                await fetch('/api/notify-managers', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        managers,
                        bookingDetails: {
                           isCancellation: true,
                           cancellationFee: cancellationFee,
                           checkIn: booking.checkIn,
                           checkOut: booking.checkOut,
                           totalAmount: booking.totalPrice,
                           propertyName: booking.propertyName || 'Property',
                           guestName: booking.guestName || user?.displayName || 'Guest',
                           guestEmail: booking.guestEmail || user?.email || '',
                           guestPhone: booking.guestPhone || '',
                           selectedBedrooms: rooms,
                           isTestProperty: isTestProperty
                        }
                    })
                });
            } catch (notifyErr) {
                console.error("Failed to notify managers of cancellation:", notifyErr);
            }

            // Refresh list locally
            setBookings(prev => prev.map(b => b.id === booking.id ? { ...b, status: 'cancelled', cancellationFee } : b));
            
            const refundMsg = refundAmount > 0 && booking.paymentIntentId 
                ? `\n\nA refund of $${(refundAmount / 100).toFixed(2)} has been issued to your original payment method.`
                : "";
            alert(`Booking cancelled successfully.${refundMsg}`);
        } catch (err: any) {
            alert(`Failed to cancel: ${err.message}`);
        }
    };

    const handleDeleteCancelled = async (bookingId: string) => {
        if (!window.confirm("Are you sure you want to permanently delete this cancelled booking record?")) return;
        try {
            await updateDoc(doc(db, 'bookings', bookingId), {
                deletedByGuest: true,
                updatedAt: serverTimestamp()
            });
            setBookings(prev => prev.filter(b => b.id !== bookingId));
        } catch (err: any) {
            alert(`Failed to delete booking: ${err.message}`);
        }
    };

    const handleSaveEdit = async (checkIn: string, checkOut: string, priceDetails: any, selectedBedrooms: any[], rentalMode: 'entire' | 'room') => {
        if (!editingBooking || !user) return;
        
        if (priceDetails.sameDayModificationFee > 0) {
            const confirmChange = window.confirm(
                `⚠️ Same-Day Booking Modification Policy:\n\n` +
                `Because your original booking check-in is scheduled for today, changing your check-in to a later date incurs a 50% nightly fee penalty ($${(priceDetails.sameDayModificationFee).toFixed(2)}) for tonight.\n\n` +
                `Do you understand and wish to proceed with this date change?`
            );
            if (!confirmChange) return;
        }

        const newTotal = Math.round(priceDetails.grandTotal * 100);
        const oldTotal = editingBooking.totalPrice;
        const diff = newTotal - oldTotal;

        if (diff < 0 && editingBooking.paymentIntentId) {
            const confirmRefund = window.confirm(`Your new booking total is $${(newTotal / 100).toFixed(2)}, which is $${(Math.abs(diff) / 100).toFixed(2)} less than your original payment.\n\nWe will issue a refund of $${(Math.abs(diff) / 100).toFixed(2)} to your original payment method.\n\nProceed with changes?`);
            if (!confirmRefund) return;

            try {
                const refundRes = await fetch('/api/refund-payment', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        paymentIntentId: editingBooking.paymentIntentId,
                        amount: Math.abs(diff)
                    })
                });

                if (!refundRes.ok) {
                    const errData = await refundRes.json();
                    throw new Error(errData.error || "Refund failed");
                }
            } catch (e: any) {
                console.error("[MyBookings] Refund error:", e);
                alert(`We couldn't automatically issue a refund: ${e.message}. Please contact support to complete your modification.`);
                return;
            }
        } else if (diff > 0) {
            try {
                const sessionRes = await fetch('/api/create-modification-checkout-session', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ 
                        bookingId: editingBooking.id,
                        checkIn,
                        checkOut,
                        amount: diff,
                        priceDetails,
                        selectedBedrooms,
                        rentalMode
                    })
                });

                if (!sessionRes.ok) {
                    const errText = await sessionRes.text();
                    throw new Error(errText || "Failed to create modification checkout session");
                }
                const { url } = await sessionRes.json();
                if (url) {
                    console.log("[MyBookings] Redirecting to modification checkout session URL:", url);
                    setEditingBooking(null);
                    setStripeRedirectUrl(url);
                    
                    if (window.self === window.top) {
                        const newWindow = window.open(url, '_blank', 'noopener,noreferrer');
                        if (!newWindow || newWindow.closed || typeof newWindow.closed === 'undefined') {
                            console.warn("[MyBookings] Pop-up blocked or failed to open. Fallback to direct redirect.");
                            window.location.href = url;
                        }
                    } else {
                        console.log("[MyBookings] Running inside an iframe. Displaying manual payment dialog to avoid browser pop-up blocks and policy restrictions.");
                    }
                } else {
                    throw new Error("No redirect URL returned from modification checkout session");
                }
                return;
            } catch (e: any) {
                alert(`Error initializing additional payment: ${e.message}`);
                return;
            }
        }

        await finalizeBookingUpdate(checkIn, checkOut, newTotal, selectedBedrooms, rentalMode, priceDetails);
    };

    const finalizeBookingUpdateOnRedirect = async (
        bookingId: string,
        checkIn: string,
        checkOut: string,
        newTotal: number,
        selectedBedrooms: any[],
        rentalMode: 'entire' | 'room',
        priceDetails?: any
    ) => {
        try {
            const cleanCheckIn = checkIn.split('T')[0];
            const cleanCheckOut = checkOut.split('T')[0];
            
            const bDoc = await getDoc(doc(db, 'bookings', bookingId));
            if (!bDoc.exists()) {
                console.error("Booking not found on redirect callback");
                return;
            }
            const bData = bDoc.data();
            
            try {
                const oldRooms = bData.selectedBedrooms || (bData.selectedBedroom ? [bData.selectedBedroom] : []);
                if (oldRooms.length > 0) {
                    for (const room of oldRooms) {
                        await deleteDoc(doc(db, 'blackout_dates', `maint-${bookingId}-${room.roomNumber}`));
                    }
                } else {
                    await deleteDoc(doc(db, 'blackout_dates', `maint-${bookingId}`));
                }
            } catch (err) {
                console.warn("Minor: Failed to cleanup old blackouts", err);
            }

            const updatedPriceDetails = priceDetails ? { ...priceDetails } : (bData.priceDetails ? { ...bData.priceDetails } : {});
            const datesChanged = bData.checkIn !== cleanCheckIn || bData.checkOut !== cleanCheckOut;
            if (datesChanged) {
                updatedPriceDetails.datesEdited = true;
                updatedPriceDetails.datesEditedAt = new Date().toISOString();
            }

            const updatePayload: any = {
                checkIn: cleanCheckIn,
                checkOut: cleanCheckOut,
                totalPrice: newTotal,
                selectedBedrooms: selectedBedrooms.length > 0 ? selectedBedrooms : null,
                selectedBedroom: null,
                updatedAt: serverTimestamp(),
                priceDetails: updatedPriceDetails
            };
            await updateDoc(doc(db, 'bookings', bookingId), updatePayload);

            try {
                const checkOutDate = new Date(cleanCheckOut + 'T12:00:00'); 
                const dayAfterDate = new Date(checkOutDate);
                dayAfterDate.setDate(dayAfterDate.getDate() + 1);
                const blackoutDateString = dayAfterDate.toISOString().split('T')[0];
                
                if (rentalMode === 'room' && selectedBedrooms.length > 0) {
                    for (const room of selectedBedrooms) {
                        await setDoc(doc(db, 'blackout_dates', `maint-${bookingId}-${room.roomNumber}`), {
                            propertyId: bData.propertyId,
                            date: blackoutDateString,
                            targetType: 'room',
                            roomNumber: room.roomNumber,
                            reason: `Maintenance/Cleaning for Booking ${bData.bookingRef} (Room ${room.roomNumber})`,
                            createdAt: serverTimestamp()
                        });
                    }
                } else {
                    await setDoc(doc(db, 'blackout_dates', `maint-${bookingId}`), {
                        propertyId: bData.propertyId,
                        date: blackoutDateString,
                        targetType: 'property',
                        reason: `Maintenance/Cleaning for Booking ${bData.bookingRef}`,
                        createdAt: serverTimestamp()
                    });
                }
            } catch (err) {
                console.warn("Minor: Failed to set new blackouts", err);
            }

            alert("Booking modification confirmed and paid successfully!");
            window.location.href = window.location.origin + window.location.pathname;
        } catch (error: any) {
            console.error("Error finalizing booking update on redirect:", error);
            alert(`Error confirming payment callback: ${error.message}`);
        }
    };

    const finalizeBookingUpdate = async (checkIn: string, checkOut: string, newTotal: number, selectedBedrooms: any[], rentalMode: 'entire' | 'room', priceDetails?: any) => {
        if (!editingBooking || !user) return;
        try {
            const cleanCheckIn = checkIn.split('T')[0];
            const cleanCheckOut = checkOut.split('T')[0];
            
            // 1. Cleanup old maintenance blackouts
            try {
                const oldRooms = editingBooking.selectedBedrooms || (editingBooking.selectedBedroom ? [editingBooking.selectedBedroom] : []);
                if (oldRooms.length > 0) {
                    for (const room of oldRooms) {
                        await deleteDoc(doc(db, 'blackout_dates', `maint-${editingBooking.id}-${room.roomNumber}`));
                    }
                } else {
                    await deleteDoc(doc(db, 'blackout_dates', `maint-${editingBooking.id}`));
                }
            } catch (err) {
                console.warn("Minor: Failed to cleanup old blackouts", err);
            }

            // 2. Update Booking
            const updatedPriceDetails = priceDetails ? { ...priceDetails } : (editingBooking.priceDetails ? { ...editingBooking.priceDetails } : {});
            // Check if dates have actually changed on the edit
            const datesChanged = editingBooking.checkIn !== cleanCheckIn || editingBooking.checkOut !== cleanCheckOut;
            if (datesChanged) {
                updatedPriceDetails.datesEdited = true;
                updatedPriceDetails.datesEditedAt = new Date().toISOString();
            }

            const updatePayload: any = {
                checkIn: cleanCheckIn,
                checkOut: cleanCheckOut,
                totalPrice: newTotal,
                selectedBedrooms: selectedBedrooms.length > 0 ? selectedBedrooms : null,
                selectedBedroom: null, // Wipe legacy field if exists
                updatedAt: serverTimestamp(),
                priceDetails: updatedPriceDetails
            };
            await updateDoc(doc(db, 'bookings', editingBooking.id), updatePayload);

            // 3. Create new maintenance blackouts
            try {
                const checkOutDate = new Date(cleanCheckOut + 'T12:00:00'); 
                const dayAfterDate = new Date(checkOutDate);
                dayAfterDate.setDate(dayAfterDate.getDate() + 1);
                const blackoutDateString = dayAfterDate.toISOString().split('T')[0];
                
                if (rentalMode === 'room' && selectedBedrooms.length > 0) {
                    for (const room of selectedBedrooms) {
                        await setDoc(doc(db, 'blackout_dates', `maint-${editingBooking.id}-${room.roomNumber}`), {
                            propertyId: editingBooking.propertyId,
                            date: blackoutDateString,
                            targetType: 'room',
                            roomNumber: room.roomNumber,
                            reason: `Maintenance/Cleaning for Booking ${editingBooking.bookingRef} (Room ${room.roomNumber})`,
                            createdAt: serverTimestamp()
                        });
                    }
                } else {
                    await setDoc(doc(db, 'blackout_dates', `maint-${editingBooking.id}`), {
                        propertyId: editingBooking.propertyId,
                        date: blackoutDateString,
                        targetType: 'property',
                        roomNumber: null,
                        reason: `Maintenance/Cleaning for Booking ${editingBooking.bookingRef}`,
                        createdAt: serverTimestamp()
                    });
                }
            } catch (blackoutErr) {
                console.warn("Failed to create maintenance blackout on edit", blackoutErr);
            }
            
            // 4. Notify Managers
            try {
                const managersSnap = await getDocs(query(collection(db, 'property_managers'), where('enabled', '==', true)));
                const managers = managersSnap.docs.map(d => d.data());
                
                const propSnap = await getDoc(doc(db, 'properties', editingBooking.propertyId));
                const isTestProperty = propSnap.exists() && propSnap.data().isTestProperty;

                const finalRooms = selectedBedrooms.length > 0 
                    ? selectedBedrooms 
                    : (editingBooking.selectedBedrooms || (editingBooking.selectedBedroom ? [editingBooking.selectedBedroom] : []));

                await fetch('/api/notify-managers', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                       managers,
                       bookingDetails: {
                          isUpdate: true,
                          originalCheckIn: editingBooking.checkIn,
                          originalCheckOut: editingBooking.checkOut,
                          checkIn: cleanCheckIn,
                          checkOut: cleanCheckOut,
                          totalAmount: newTotal,
                          propertyName: editingBooking.propertyName || 'Property',
                          guestName: user.displayName || editingBooking.guestName || 'Guest',
                          guestEmail: user.email || editingBooking.guestEmail || '',
                          guestPhone: editingBooking.guestPhone || '',
                          accessCode: editingBooking.accessCode,
                          selectedBedrooms: finalRooms,
                          isTestProperty: isTestProperty
                       }
                    })
                });
            } catch (notifyErr) {
                console.error("Failed to send update notification:", notifyErr);
            }
            
            setBookings(prev => prev.map(b => b.id === editingBooking.id ? { 
                ...b, 
                checkIn: cleanCheckIn, 
                checkOut: cleanCheckOut,
                totalPrice: newTotal,
                selectedBedrooms: selectedBedrooms.length > 0 ? selectedBedrooms : null,
                priceDetails: updatedPriceDetails
            } : b));
            
            alert("Booking successfully updated! Notifications have been sent.");
            setEditingBooking(null);
        } catch (err: any) {
            alert(`Failed to update booking: ${err.message}`);
        }
    };

    if (loading || fetching) return <div className="min-h-screen bg-slate-50 flex items-center justify-center font-sans">Loading bookings...</div>;

    const activeBookingsList = bookings.filter(b => b.status !== 'cancelled' && !b.checkedOut);
    const hasActiveBookings = activeBookingsList.length > 0;
    const firstActiveBooking = activeBookingsList[0];
    const firstActiveAccessCode = firstActiveBooking?.accessCode;
    const firstActiveRoomLock = firstActiveBooking 
      ? (firstActiveBooking.selectedBedrooms || (firstActiveBooking.selectedBedroom ? [firstActiveBooking.selectedBedroom] : []))[0]?.roomLockNumber 
      : undefined;

    const getFilteredBookings = () => {
        return bookings.filter(b => {
            if (filter === 'active') {
                return b.status !== 'cancelled' && !b.checkedOut;
            } else if (filter === 'checked-out') {
                return b.status !== 'cancelled' && b.checkedOut;
            } else {
                return b.status === 'cancelled';
            }
        });
    };

    const adminSortedBookings = [...bookings].sort((a, b) => {
        const dateA = a.checkIn || '';
        const dateB = b.checkIn || '';
        return adminSortOrder === 'desc' 
            ? dateB.localeCompare(dateA)
            : dateA.localeCompare(dateB);
    });

    return (
        <div className="min-h-screen bg-slate-50 flex flex-col font-sans text-slate-900 pb-12">
            <header className="pt-6 px-6 max-w-5xl mx-auto w-full mb-8">
                <div className="flex justify-between items-center bg-white rounded-2xl shadow-sm border border-slate-200 py-3 px-4">
                    <Link to="/" className="flex items-center gap-2 text-slate-500 hover:text-indigo-600 font-bold transition-colors">
                        <div className="bg-slate-100 p-1.5 rounded-lg"><ChevronLeft size={18} /></div> Back to Home
                    </Link>
                    <div className="flex items-center gap-4">
                        {(user?.role === 'admin' || isAdminEmail(user?.email)) && (
                            <Link 
                                to="/device-settings" 
                                className="text-xs sm:text-sm font-bold text-slate-600 hover:text-indigo-600 flex items-center gap-1.5 transition-colors"
                                title="Device Settings & Firmware"
                            >
                                <Cpu size={15} className="text-indigo-600" />
                                <span>Device Settings</span>
                            </Link>
                        )}
                        {user && (
                            <button
                                type="button"
                                onClick={openUserSettings}
                                className="text-xs sm:text-sm font-bold text-slate-600 hover:text-indigo-600 flex items-center gap-1.5 transition-colors cursor-pointer"
                                title={`User Settings • Auto-logoff: ${user.inactivityTimeoutMinutes} min`}
                            >
                                <Settings size={15} className="text-indigo-600" />
                                <span className="hidden sm:inline">User Settings ({user.inactivityTimeoutMinutes}m)</span>
                            </button>
                        )}
                        <div className="font-bold text-slate-800 flex items-center gap-2">
                            <CalendarIcon size={18} className="text-indigo-500" />
                            My Bookings
                        </div>
                    </div>
                </div>
            </header>

            <main className="flex-1 max-w-5xl mx-auto w-full px-6">
                <h1 className="text-3xl font-bold tracking-tight text-slate-900 mb-6">
                    {user?.role === 'admin' ? "Reservations Database Dashboard" : "Your Travel Itineraries"}
                </h1>

                {user?.role === 'admin' ? (
                    <AdminBookings 
                        bookings={bookings} 
                        globalSettings={globalSettings} 
                        onCancelBooking={handleCancel}
                        onCheckoutBooking={executeCheckout}
                    />
                ) : (
                    <>
                        <div className="bg-amber-50/50 border border-amber-200/60 rounded-3xl p-6 mb-8 text-sm font-medium text-slate-700 space-y-2.5">
                            <p className="text-amber-850 font-bold flex items-center gap-1.5 text-base">
                               ⚠️ Important Rental Conduct & House Rules
                            </p>
                            <p className="text-slate-600 leading-relaxed">
                               • <strong>Not Pet Friendly:</strong> Properties supported by this application are strictly **not pet-friendly**. No pets or animals of any kind are brandished or allowed.
                            </p>
                            <p className="text-slate-600 leading-relaxed">
                               • <strong>Zero Tolerance Policy:</strong> There is **ZERO tolerance** for drugs, smoking, and weapons of any type on property grounds. Violations will lead to immediate cancellation of stay.
                            </p>
                            <p className="text-slate-650 leading-relaxed">
                               • <strong>Alcohol Permitted:</strong> Responsible consumption of **alcohol is OK**.
                            </p>
                        </div>

                        <div className="flex gap-4 mb-6">
                    <button 
                        id="tab-active"
                        onClick={() => setFilter('active')} 
                        className={`px-4 py-2 rounded-full font-bold transition-all ${filter === 'active' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}
                    >
                        Active
                    </button>
                    <button 
                        id="tab-checked-out"
                        onClick={() => setFilter('checked-out')} 
                        className={`px-4 py-2 rounded-full font-bold transition-all ${filter === 'checked-out' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}
                    >
                        Checked-Out
                    </button>
                    <button 
                        id="tab-cancelled"
                        onClick={() => setFilter('cancelled')} 
                        className={`px-4 py-2 rounded-full font-bold transition-all ${filter === 'cancelled' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}
                    >
                        Cancelled
                    </button>
                </div>

                {filter === 'active' && hasActiveBookings && (
                    <YamiryLockGuide 
                        accessCode={firstActiveAccessCode} 
                        roomLockNumber={firstActiveRoomLock} 
                    />
                )}

                {getFilteredBookings().length === 0 ? (
                    <div className="text-center p-12 bg-white rounded-3xl border border-slate-200 shadow-sm">
                        <CalendarIcon className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                        <h3 className="text-xl font-bold text-slate-700 mb-2">No {filter} Bookings</h3>
                        <p className="text-slate-500 mb-6">
                            You haven't {
                                filter === 'active' 
                                ? 'booked any active properties' 
                                : filter === 'checked-out' 
                                ? 'checked out of any properties' 
                                : 'cancelled any reservations'
                            } yet.
                        </p>
                        {filter === 'active' && (
                            <Link to="/" className="inline-block bg-indigo-600 text-white font-bold py-3 px-8 rounded-xl hover:bg-indigo-500 transition-colors shadow-sm">
                                Explore Properties
                            </Link>
                        )}
                    </div>
                ) : (
                    <div className="space-y-6">
                        {getFilteredBookings().map(booking => {
                            const checkInDate = parseISO(booking.checkIn);
                            const checkOutDate = parseISO(booking.checkOut);
                            const hoursUntilCheckIn = differenceInHours(checkInDate, new Date());
                            const tripDays = Math.max(1, Math.round((checkOutDate.getTime() - checkInDate.getTime()) / (1000 * 60 * 60 * 24)));
                            
                            let freeCancelHoursBefore = 48;
                            if (globalSettings?.cancellationRules && globalSettings.cancellationRules.length > 0) {
                                const sortedRules = [...globalSettings.cancellationRules].sort((a,b) => b.minBookingDays - a.minBookingDays);
                                const appliedRule = sortedRules.find((r: any) => tripDays >= r.minBookingDays);
                                if (appliedRule) {
                                    freeCancelHoursBefore = appliedRule.freeCancelHoursBefore;
                                }
                            }
                            const bookingCheckInYMD = booking.checkIn.split('T')[0];
                            const bookingCheckOutYMD = booking.checkOut.split('T')[0];
                            const today = new Date();
                            const year = today.getFullYear();
                            const month = String(today.getMonth() + 1).padStart(2, '0');
                            const day = String(today.getDate()).padStart(2, '0');
                            const todayYMD = `${year}-${month}-${day}`;
                            const isSameDayOrPastCheckIn = bookingCheckInYMD <= todayYMD;
                            const isCheckoutToday = bookingCheckOutYMD === todayYMD;

                            // Users can edit dates as long as it's active, they haven't checked out yet, and checkout is NOT today
                            const canEditDates = (booking.status === 'confirmed' || booking.status === 'pending' || booking.status === 'pending_payment') && !booking.checkedOut && !isCheckoutToday;
                            // Guest can cancel if they haven't checked out yet, and check-in is NOT today or in the past (same-day bookings forfeit cancellation)
                            const canCancel = ((booking.status === 'confirmed' || booking.status === 'pending' || booking.status === 'pending_payment') && !booking.checkedOut && !isSameDayOrPastCheckIn) || (user?.role === 'admin');
                            const isLate = hoursUntilCheckIn < freeCancelHoursBefore;

                            return (
                                <div key={booking.id} className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-sm flex flex-col md:flex-row">
                                    <div className="md:w-64 h-48 md:h-auto bg-slate-100 relative shrink-0">
                                        {filter !== 'cancelled' && booking.propertyImage ? (
                                            <img src={booking.propertyImage} alt={booking.propertyName} className="w-full h-full object-cover" />
                                        ) : (
                                            <div className="w-full h-full flex flex-col items-center justify-center text-slate-400">
                                                <Home size={32} className="mb-2 opacity-50" />
                                                <span className="text-sm font-medium">No Image</span>
                                            </div>
                                        )}
                                        <div className={`absolute top-4 left-4 text-xs font-bold uppercase tracking-widest px-3 py-1 rounded-full shadow-md text-white ${
                                                booking.checkedOut ? 'bg-indigo-600' :
                                                booking.status === 'confirmed' ? 'bg-emerald-500' :
                                                booking.status === 'cancelled' ? 'bg-rose-500' :
                                                'bg-amber-500'
                                            }`}>
                                            {booking.checkedOut ? 'Checked Out' : (booking.status === 'pending_payment' ? 'Pending Payment' : (booking.status === 'confirmed' ? 'Confirmed' : (booking.status === 'pending' ? 'Pending' : (booking.status === 'cancelled' ? 'Cancelled' : booking.status))))}
                                        </div>
                                    </div>
                                    
                                    <div className="p-6 md:p-8 flex-1 flex flex-col">
                                        <div className="flex justify-between items-start mb-4">
                                            <div>
                                                <h3 className="text-2xl font-bold text-slate-900 mb-1 tracking-tight">{booking.propertyName}</h3>
                                                <div className="text-sm font-mono text-slate-400 bg-slate-50 inline-block px-2 py-1 rounded-md border border-slate-100">
                                                    Ref: {booking.bookingRef || booking.id.substring(0, 8)}
                                                 </div>
                                                 {booking.createdAt && (
                                                     <div className="text-xs text-slate-500 mt-2 flex items-center gap-1.5 flex-wrap">
                                                         <span className="font-semibold text-slate-500">Booked on:</span>
                                                         <span className="font-mono bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded border border-indigo-100/50 font-bold whitespace-nowrap">{formatBookedDateTime(booking.createdAt)}</span>
                                                     </div>
                                                 )}
                                                 {booking.priceDetails?.datesEditedAt && (
                                                     <div className="text-xs text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
                                                         <span className="font-semibold text-slate-500">Last Edited:</span>
                                                         <span className="font-mono bg-amber-50 text-amber-800 px-2 py-0.5 rounded border border-amber-200/50 font-bold whitespace-nowrap">{formatBookedDateTime(booking.priceDetails.datesEditedAt)}</span>
                                                     </div>
                                                 )}
                                            </div>
                                            {booking.status !== 'cancelled' ? (
                                                <div className="text-right">
                                                    {booking.lateCheckoutFee ? (
                                                        <div className="flex flex-col items-end">
                                                            <span className="text-xs text-slate-400 line-through font-normal font-mono">Base: ${(booking.totalPrice / 100).toFixed(2)}</span>
                                                            <span className="text-xs text-rose-500 font-normal font-mono">+ Late: ${(booking.lateCheckoutFee / 100).toFixed(2)}</span>
                                                            <span className="text-xl font-extrabold text-slate-950 font-mono">Total: ${((booking.totalPrice + booking.lateCheckoutFee) / 100).toFixed(2)}</span>
                                                        </div>
                                                    ) : (
                                                        <div className="text-2xl font-bold text-emerald-600">${(booking.totalPrice / 100).toFixed(2)}</div>
                                                    )}
                                                </div>
                                            ) : (
                                                <button 
                                                    onClick={() => handleDeleteCancelled(booking.id)}
                                                    className="p-2 text-slate-400 hover:text-rose-600 transition-colors"
                                                    title="Delete cancelled booking record"
                                                >
                                                    <Trash2 size={20} />
                                                </button>
                                            )}
                                        </div>

                                        {booking.invoiceDetails && !booking.invoiceDetails.paid && (
                                            <div className="mb-6 p-4 bg-amber-50 border border-amber-200 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 shadow-sm">
                                                <div className="space-y-1">
                                                    <div className="text-xs font-extrabold text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
                                                        <Receipt size={16} className="text-amber-600" /> Pending Sponsor Invoice #{booking.invoiceDetails.invoiceNumber || "Manual"}
                                                    </div>
                                                    <p className="text-xs text-amber-800">
                                                        Amount Due: <strong className="font-mono text-slate-900">${(booking.invoiceDetails.grandTotal || (booking.totalPrice / 100)).toFixed(2)}</strong> &bull; Due: {booking.invoiceDetails.dueDate || "Upon Receipt"}
                                                    </p>
                                                </div>
                                                <Link 
                                                    to={`/pay-invoice/${booking.id}`}
                                                    className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition-all shadow-md flex items-center gap-1.5 shrink-0"
                                                >
                                                    <CreditCard size={14} /> Review Agreements & Pay Invoice
                                                </Link>
                                            </div>
                                        )}

                                        {/* 5-DAY INVOICE RENEWAL NOTIFICATION CARD */}
                                        {(() => {
                                            if (booking.status === 'cancelled' || booking.checkedOut) return null;
                                            
                                            const checkOutDateObj = new Date(booking.checkOut + 'T12:00:00');
                                            const checkInDateObj = new Date(booking.checkIn + 'T12:00:00');
                                            const todayObj = new Date();
                                            
                                            const diffMs = checkOutDateObj.getTime() - todayObj.getTime();
                                            const daysUntilEnd = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
                                            
                                            if (daysUntilEnd > 5 || daysUntilEnd < 0) return null;
                                            
                                            const stayDays = Math.max(1, Math.round((checkOutDateObj.getTime() - checkInDateObj.getTime()) / (1000 * 60 * 60 * 24)));
                                            
                                            const renewalCheckOutObj = new Date(checkOutDateObj);
                                            renewalCheckOutObj.setDate(renewalCheckOutObj.getDate() + stayDays);
                                            const renewalCheckOutStr = renewalCheckOutObj.toISOString().split('T')[0];
                                            
                                            let baseRenewalSubtotal = 0;
                                            if (booking.invoiceDetails?.baseAmount) {
                                                baseRenewalSubtotal = Number(booking.invoiceDetails.baseAmount);
                                            } else if (booking.priceDetails?.baseTotal) {
                                                baseRenewalSubtotal = Number(booking.priceDetails.baseTotal);
                                            } else {
                                                baseRenewalSubtotal = (booking.totalPrice / 100);
                                            }
                                            
                                            const renewalGrandTotal = Math.round((((baseRenewalSubtotal + 0.30) / (1 - 0.029)) * (1 + 0.004)) * 100) / 100;
                                            const decision = booking.renewalDecision || 'pending';

                                            // Check if requested extension days conflict with any other booking for the same property/rooms
                                            const isExtensionDaysAvailable = !bookings.some(other => {
                                                if (other.id === booking.id || other.status === 'cancelled') return false;
                                                if (other.propertyId !== booking.propertyId) return false;
                                                const otherIn = other.checkIn.split('T')[0];
                                                const otherOut = other.checkOut.split('T')[0];
                                                const overlaps = otherIn < renewalCheckOutStr && otherOut > booking.checkOut.split('T')[0];
                                                if (!overlaps) return false;
                                                if (booking.rentalMode === 'entire' || other.rentalMode === 'entire') return true;
                                                const currentRooms = (booking.selectedBedrooms && booking.selectedBedrooms.length > 0)
                                                    ? booking.selectedBedrooms.map((r: any) => String(r.roomNumber || r))
                                                    : (booking.selectedBedroom ? [String(booking.selectedBedroom.roomNumber || booking.selectedBedroom)] : []);
                                                const otherRooms = (other.selectedBedrooms && other.selectedBedrooms.length > 0)
                                                    ? other.selectedBedrooms.map((r: any) => String(r.roomNumber || r))
                                                    : (other.selectedBedroom ? [String(other.selectedBedroom.roomNumber || other.selectedBedroom)] : []);
                                                if (currentRooms.length === 0 || otherRooms.length === 0) return true;
                                                return currentRooms.some(r => otherRooms.includes(r));
                                            });

                                            return (
                                                <div id={`invoice-renewal-notice-${booking.id}`} className="mb-6 p-5 rounded-2xl border bg-slate-900 border-indigo-500/40 text-white shadow-xl space-y-4">
                                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
                                                        <div className="flex items-center gap-3">
                                                            <div className="p-2.5 bg-indigo-500/20 text-indigo-400 rounded-xl border border-indigo-500/30">
                                                                <Receipt size={22} />
                                                            </div>
                                                            <div>
                                                                <div className="flex items-center gap-2 flex-wrap">
                                                                    <h4 className="font-extrabold text-sm text-indigo-200 uppercase tracking-wide">
                                                                        5-Day Stay & Invoice Renewal Notice
                                                                    </h4>
                                                                    <span className="bg-amber-500/20 text-amber-400 text-[10px] font-bold px-2 py-0.5 rounded-full border border-amber-500/30">
                                                                        ⏰ {daysUntilEnd === 0 ? 'Ends Today' : `${daysUntilEnd} Day${daysUntilEnd === 1 ? '' : 's'} Remaining`}
                                                                    </span>
                                                                    {isExtensionDaysAvailable ? (
                                                                        <span className="bg-emerald-500/20 text-emerald-300 text-[10px] font-bold px-2 py-0.5 rounded-full border border-emerald-500/30 flex items-center gap-1">
                                                                            <CheckCircle2 size={11} className="text-emerald-400" /> Extension Days Available
                                                                        </span>
                                                                    ) : (
                                                                        <span className="bg-rose-500/20 text-rose-300 text-[10px] font-bold px-2 py-0.5 rounded-full border border-rose-500/30 flex items-center gap-1">
                                                                            <XCircle size={11} className="text-rose-400" /> Extension Unavailable
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <p className="text-xs text-slate-300 mt-0.5">
                                                                    Scheduled End Date: <strong className="text-white">{booking.checkOut.split('T')[0]}</strong> ({stayDays} Days Stay)
                                                                </p>
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {isExtensionDaysAvailable ? (
                                                        <div className="bg-slate-950/80 p-4 rounded-xl border border-slate-800 space-y-1.5 text-xs">
                                                            <p className="font-semibold text-slate-100 text-sm">
                                                                Do you plan to renew your stay using the same amount of days ({stayDays} day{stayDays === 1 ? '' : 's'}) as on your current invoice?
                                                            </p>
                                                            <p className="text-slate-400 leading-relaxed">
                                                                Extension Period: <strong className="text-indigo-300">{booking.checkOut.split('T')[0]} &rarr; {renewalCheckOutStr}</strong> ({stayDays} days) &bull; Total Renewal Cost: <strong className="text-emerald-400 font-mono">${renewalGrandTotal.toFixed(2)}</strong>
                                                            </p>
                                                        </div>
                                                    ) : (
                                                        <div className="bg-rose-950/40 p-4 rounded-xl border border-rose-800/50 space-y-1.5 text-xs">
                                                            <p className="font-bold text-rose-300 text-sm flex items-center gap-1.5">
                                                                <AlertCircle size={16} /> Extension Unavailable: Following Dates Already Booked
                                                            </p>
                                                            <p className="text-slate-300 leading-relaxed">
                                                                Another guest reservation is already confirmed for this unit from <strong className="text-white">{booking.checkOut.split('T')[0]} to {renewalCheckOutStr}</strong>. We are unable to offer an extension. Please plan for standard electronic check-out below on your departure date by 11:00 AM.
                                                            </p>
                                                        </div>
                                                    )}

                                                    {/* Renewal Option Buttons */}
                                                    {isExtensionDaysAvailable ? (
                                                        <div className="flex flex-col sm:flex-row items-center gap-3">
                                                            <button
                                                                type="button"
                                                                id={`renew-yes-btn-${booking.id}`}
                                                                onClick={() => handleUpdateRenewalDecision(booking.id, 'yes')}
                                                                className={`w-full sm:w-auto px-5 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer ${
                                                                    decision === 'yes'
                                                                        ? 'bg-emerald-600 text-white ring-2 ring-emerald-400 shadow-lg shadow-emerald-950'
                                                                        : 'bg-emerald-700/80 hover:bg-emerald-600 text-white'
                                                                }`}
                                                            >
                                                                <CheckCircle2 size={16} /> Yes, I Plan To Renew ({stayDays} Days)
                                                            </button>

                                                            <button
                                                                type="button"
                                                                id={`renew-no-btn-${booking.id}`}
                                                                onClick={() => handleUpdateRenewalDecision(booking.id, 'no')}
                                                                className={`w-full sm:w-auto px-5 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer ${
                                                                    decision === 'no'
                                                                        ? 'bg-rose-600 text-white ring-2 ring-rose-400 shadow-lg shadow-rose-950'
                                                                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                                                                }`}
                                                            >
                                                                <XCircle size={16} /> No, I Will Check-Out
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <div className="flex flex-col sm:flex-row items-center gap-3">
                                                            <button
                                                                type="button"
                                                                disabled
                                                                className="w-full sm:w-auto px-5 py-2.5 bg-slate-800/80 text-slate-500 font-bold text-xs rounded-xl border border-slate-700 cursor-not-allowed flex items-center justify-center gap-2"
                                                            >
                                                                <Lock size={14} /> Extension Booking Unavailable
                                                            </button>
                                                        </div>
                                                    )}

                                                    {/* Payment Button Behavior */}
                                                    {decision === 'yes' && (
                                                        <div className="pt-3 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-950/30 p-3.5 rounded-xl border border-emerald-800/40">
                                                            <div className="text-xs text-emerald-300 font-medium flex items-center gap-2">
                                                                <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />
                                                                <span>Renewal confirmed! Payment button is enabled to secure your stay for the next {stayDays} days.</span>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                id={`renew-pay-btn-${booking.id}`}
                                                                onClick={() => handleExecuteRenewalPayment(booking, booking.checkOut.split('T')[0], renewalCheckOutStr, renewalGrandTotal, stayDays)}
                                                                disabled={isProcessingRenewal === booking.id}
                                                                className="w-full sm:w-auto px-5 py-3 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs rounded-xl transition-all shadow-lg shadow-emerald-900/50 flex items-center justify-center gap-2 cursor-pointer shrink-0"
                                                            >
                                                                {isProcessingRenewal === booking.id ? (
                                                                    <>
                                                                        <Loader2 className="animate-spin" size={16} /> Processing Renewal...
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <CreditCard size={16} /> Pay & Secure Renewal (${renewalGrandTotal.toFixed(2)})
                                                                    </>
                                                                )}
                                                            </button>
                                                        </div>
                                                    )}

                                                    {decision === 'no' && (
                                                        <div className="pt-3 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-950/60 p-3.5 rounded-xl border border-slate-800">
                                                            <div className="text-xs text-slate-300 font-medium flex items-center gap-2">
                                                                <AlertCircle size={18} className="text-amber-400 shrink-0" />
                                                                <span>You selected NOT to renew. Payment button is disabled. Please proceed using the standard electronic check-out process below on your departure date.</span>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                id={`renew-pay-disabled-btn-${booking.id}`}
                                                                disabled
                                                                className="w-full sm:w-auto px-5 py-3 bg-slate-800 text-slate-500 font-bold text-xs rounded-xl border border-slate-700 cursor-not-allowed flex items-center justify-center gap-2 shrink-0 opacity-80"
                                                            >
                                                                <Lock size={14} /> Renewal Payment Disabled
                                                            </button>
                                                        </div>
                                                    )}

                                                    {decision === 'pending' && (
                                                        <p className="text-[11px] text-indigo-300/80 italic text-center pt-1">
                                                            Please select "Yes" or "No" above to indicate your renewal intention and enable or disable the renewal payment button.
                                                        </p>
                                                    )}
                                                </div>
                                            );
                                        })()}

                                        <div className="grid grid-cols-2 gap-4 mb-6">
                                            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
                                                <span className="block text-xs font-bold uppercase text-slate-400 tracking-wider mb-1">Check In</span>
                                                <span className="font-medium text-slate-800">{booking.checkIn.split('T')[0]}</span>
                                            </div>
                                            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
                                                <span className="block text-xs font-bold uppercase text-slate-400 tracking-wider mb-1">Check Out</span>
                                                <span className="font-medium text-slate-800">{booking.checkOut.split('T')[0]}</span>
                                            </div>
                                        </div>

                                        {booking.status !== 'cancelled' && !booking.checkedOut && (
                                            <div className="mb-6 p-4 bg-white border border-slate-100 rounded-2xl shadow-sm italic">
                                                <h4 className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 flex items-center gap-1.5">
                                                    <AlertCircle size={12} className="text-indigo-500" /> Flexible Booking Policies
                                                </h4>
                                                <ul className="text-xs text-slate-500 space-y-1.5">
                                                    <li>• <strong>Edit Dates:</strong> Extend stays or reschedule. Price differences are settled instantly.</li>
                                                    <li>• <strong>Cancel: {freeCancelHoursBefore}h window.</strong> Free cancellation until {freeCancelHoursBefore} hours before arrival.</li>
                                                </ul>
                                            </div>
                                        )}

                                        {isLate && canCancel && (
                                           <div className="mb-4 bg-amber-50 border border-amber-200 text-amber-700 p-3 rounded-xl text-xs font-medium">
                                              You are within the {freeCancelHoursBefore}-hour window of check-in. Cancellation fees will apply if you cancel or reschedule this booking.
                                           </div>
                                        )}

                                        {booking.cancellationFee !== undefined && booking.cancellationFee > 0 && booking.status === 'cancelled' && (
                                           <div className="mb-4 bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-xl text-xs font-bold">
                                              Late Cancellation Fee Assessed: ${(booking.cancellationFee / 100).toFixed(2)}
                                           </div>
                                        )}

                                        {booking.accessCode && booking.status !== 'cancelled' && (
                                            <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 mb-6 space-y-4">
                                                <div className="flex items-center gap-4">
                                                    <div className="w-10 h-10 bg-indigo-100 text-indigo-600 rounded-lg flex items-center justify-center shrink-0">
                                                        <MapPin size={20} />
                                                    </div>
                                                    <div>
                                                        <span className="block text-xs font-bold uppercase text-indigo-400 tracking-wider mb-0.5">Main Entry PIN</span>
                                                        {booking.checkedOut ? (
                                                            <span className="font-mono text-xs font-bold text-slate-400 line-through tracking-wider">Deactivated (Checked Out)</span>
                                                        ) : (
                                                            <span className="font-mono text-xl font-bold text-indigo-700 tracking-widest">{booking.accessCode}</span>
                                                        )}
                                                    </div>
                                                </div>

                                                {(booking.selectedBedrooms || (booking.selectedBedroom ? [booking.selectedBedroom] : [])).length > 0 && (
                                                    <div className="pt-2 border-t border-indigo-100 space-y-2">
                                                        {(booking.selectedBedrooms || [booking.selectedBedroom]).map((room, idx) => (
                                                            <div key={idx} className="flex justify-between items-center text-sm">
                                                                <div className="flex items-center gap-2">
                                                                    <div className="w-1.5 h-1.5 rounded-full bg-indigo-400"></div>
                                                                    <span className="font-bold text-slate-700">Room {room.roomNumber}</span>
                                                                    <span className="text-slate-400 text-[10px] uppercase font-medium">{room.type}</span>
                                                                </div>
                                                                <div className="text-right">
                                                                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Room Lock</span>
                                                                    <span className="font-mono font-bold text-indigo-600">{room.roomLockNumber}</span>
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}

                                                {/* Front Door Lock Note */}
                                                {!booking.checkedOut && (
                                                    <div className="pt-2.5 border-t border-indigo-100/70 text-xs text-indigo-950 bg-indigo-50/50 p-2.5 rounded-lg space-y-1">
                                                        <span className="font-bold block text-indigo-900 flex items-center gap-1">
                                                            🔒 FRONT DOOR DEADBOLT LOCKING:
                                                        </span>
                                                        <p className="text-slate-600 leading-relaxed font-semibold">
                                                            When locking the deadbolt on the front door, please press any key for 3-4 seconds then press the <span className="font-black text-indigo-750 uppercase">YAMIRY</span> key.
                                                        </p>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {booking.checkedOut && (
                                            <div className="mb-6 p-4 bg-slate-50 border border-slate-200 rounded-2xl shadow-inner text-slate-700 space-y-2">
                                                <h4 className="text-[11px] font-extrabold text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                                                    <AlertCircle size={12} className="text-indigo-500" /> Electronic Check-Out Summary
                                                </h4>
                                                <p className="text-xs">
                                                    Checked out successfully on <strong>{booking.checkedOutAt ? new Date(booking.checkedOutAt).toLocaleDateString() : 'N/A'}</strong> at <strong>{booking.checkedOutAt ? new Date(booking.checkedOutAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'N/A'}</strong>.
                                                </p>
                                                {booking.overdueHours ? (
                                                    <div className="text-xs bg-rose-50 text-rose-800 border border-rose-100 p-2 rounded-xl border-dashed">
                                                        ⚠️ Check-out was <strong>{booking.overdueHours} hour(s) late</strong> (past the 11:00 AM deadline). A late check-out fee of <strong>${((booking.lateCheckoutFee || 0) / 100).toFixed(2)}</strong> has been added to your bill.
                                                    </div>
                                                ) : (
                                                    <div className="text-xs bg-emerald-50 text-emerald-800 border border-emerald-100 p-2 rounded-xl">
                                                        ✅ Checked out on time! Thank you for staying with us.
                                                    </div>
                                                )}

                                                <div className="mt-3 p-3.5 bg-indigo-50/90 border border-indigo-200/90 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                                                    <div className="space-y-0.5">
                                                        <div className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                                                            <Star size={13} className="fill-amber-400 text-amber-400" />
                                                            <span>How was your stay? Complete our 5-Question Survey</span>
                                                        </div>
                                                        <p className="text-[11px] text-indigo-800/80 leading-relaxed">
                                                            We always strive for a 5-star experience! Share your feedback with property management or leave a comment on our Review Page.
                                                        </p>
                                                    </div>
                                                    <div className="flex items-center gap-2 flex-shrink-0 w-full sm:w-auto">
                                                        <Link
                                                            to={`/survey?ref=${booking.id}&property=${encodeURIComponent((booking as any).propertyName || 'Stonewall Villa')}&guest=${encodeURIComponent(booking.guestName || user?.displayName || 'Guest')}&email=${encodeURIComponent(booking.guestEmail || user?.email || '')}&stayType=booking`}
                                                            className="flex-1 sm:flex-none text-center px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors"
                                                        >
                                                            Take Survey
                                                        </Link>
                                                        <Link
                                                            to={`/reviews?prop=${encodeURIComponent((booking as any).propertyName || 'Stonewall Villa')}&ref=${booking.id}`}
                                                            className="flex-1 sm:flex-none text-center px-3 py-1.5 bg-white hover:bg-slate-50 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-bold shadow-2xs transition-colors flex items-center justify-center gap-1"
                                                        >
                                                            <MessageSquare size={12} />
                                                            <span>Reviews</span>
                                                        </Link>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {booking.checkedOut && (() => {
                                            const breakdown = getBookingPriceBreakdown(booking, globalSettings);
                                            const grandTotalVal = (breakdown.grandTotal || 0) + ((booking.lateCheckoutFee || 0) / 100);
                                            return (
                                                <div className="mb-6 border border-slate-200 shadow-sm rounded-2xl overflow-hidden bg-slate-50">
                                                    <div className="bg-slate-100 py-3 px-4 border-b border-slate-200">
                                                        <h4 className="text-xs font-bold uppercase text-slate-600 tracking-wider flex items-center justify-between">
                                                            <span>🧾 Paid Final Bill Breakdown</span>
                                                            <a 
                                                                href={`/api/bookings/${booking.id}/invoice.pdf`} 
                                                                target="_blank" 
                                                                rel="noopener noreferrer"
                                                                className="text-xs font-bold text-indigo-600 hover:text-indigo-850 underline flex items-center gap-1 normal-case"
                                                            >
                                                                View PDF Invoice
                                                            </a>
                                                        </h4>
                                                    </div>
                                                    <div className="p-4 space-y-2 text-xs">
                                                        <div className="flex justify-between items-center text-slate-600">
                                                            <span>Room / Property Rental ({breakdown.nights} Nights)</span>
                                                            <span className="font-mono text-slate-900 font-medium">${(breakdown.baseTotal || 0).toFixed(2)}</span>
                                                        </div>
                                                        <div className="flex justify-between items-center text-slate-600">
                                                            <span>Cleaning Service Fee</span>
                                                            <span className="font-mono text-slate-900 font-medium">${(breakdown.cleaningFee || 0).toFixed(2)}</span>
                                                        </div>
                                                        {breakdown.discount > 0 && (
                                                            <div className="flex justify-between items-center text-emerald-600 font-medium">
                                                                <span>Weekly Stay Discount (10%)</span>
                                                                <span className="font-mono">-${(breakdown.discount || 0).toFixed(2)}</span>
                                                            </div>
                                                        )}
                                                        {breakdown.sameDayModificationFee > 0 && (
                                                            <div className="flex justify-between items-center text-indigo-600 font-medium">
                                                                <span>Same-Day Modification Surcharge</span>
                                                                <span className="font-mono">${(breakdown.sameDayModificationFee || 0).toFixed(2)}</span>
                                                            </div>
                                                        )}
                                                        <div className="flex justify-between items-center text-slate-650">
                                                            <span>Lodging Taxes (12%)</span>
                                                            <span className="font-mono text-slate-900 font-medium">${(breakdown.taxes || 0).toFixed(2)}</span>
                                                        </div>
                                                        {(booking.lateCheckoutFee || 0) > 0 && (
                                                            <div className="flex justify-between items-center text-rose-600 font-bold">
                                                                <span>Late Check-out Surcharge ({booking.overdueHours}h)</span>
                                                                <span className="font-mono">+${((booking.lateCheckoutFee || 0) / 100).toFixed(2)}</span>
                                                            </div>
                                                        )}
                                                        <div className="pt-2 border-t border-slate-200 flex justify-between items-center text-slate-900 font-extrabold text-sm">
                                                            <span>Final Paid Bill Total</span>
                                                            <span className="font-mono text-indigo-600">${grandTotalVal.toFixed(2)}</span>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })()}

                                        <div className="mt-auto flex flex-col gap-3 pt-6 border-t border-slate-100">
                                            {booking.status !== 'cancelled' && (
                                                <Link 
                                                    to={`/itinerary/${booking.id}`}
                                                    className="w-full bg-indigo-600 text-white font-bold py-3 rounded-xl transition-colors flex justify-center items-center gap-2 hover:bg-indigo-500 shadow-sm"
                                                >
                                                    <Printer size={18} /> View Itinerary
                                                </Link>
                                            )}

                                            {(booking.status === 'confirmed' || booking.status === 'pending' || booking.status === 'pending_payment') && !booking.checkedOut && (
                                                <div className="flex flex-col gap-3 w-full">
                                                    {/* Check-In Button */}
                                                    {!booking.checkedIn && (() => {
                                                        const dateParts = booking.checkIn.split('T')[0].split('-').map(Number);
                                                        const checkInTimeObj = new Date(dateParts[0], dateParts[1] - 1, dateParts[2], 16, 0, 0); // Global Check-In: 4:00 PM
                                                        const isPastCheckInTime = new Date() >= checkInTimeObj;
                                                        return (
                                                            <div className="w-full" id={`checkin-container-${booking.id}`}>
                                                                <button 
                                                                    id={`btn-checkin-${booking.id}`}
                                                                    onClick={() => executeCheckin(booking.id)}
                                                                    disabled={!isPastCheckInTime || checkinProcessing}
                                                                    className={`w-full font-extrabold py-3.5 px-4 rounded-xl transition-all flex justify-center items-center gap-2 border shadow-sm ${
                                                                        isPastCheckInTime 
                                                                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 hover:scale-[1.01] active:scale-[0.99] cursor-pointer' 
                                                                        : 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                                                                    }`}
                                                                >
                                                                    🔑 {checkinProcessing ? 'Processing Check-in...' : 'Complete Electronic Check-In'}
                                                                </button>
                                                                {!isPastCheckInTime && (
                                                                    <p className="text-[11px] text-slate-500 mt-1.5 text-center font-medium" id={`checkin-alert-${booking.id}`}>
                                                                        Electronic check-in becomes available at the global 4:00 PM check-in time on {booking.checkIn.split('T')[0]}.
                                                                    </p>
                                                                )}
                                                            </div>
                                                        );
                                                    })()}

                                                    {/* Check-Out Button (Only available if already checked-in, or if admin) */}
                                                    {(booking.checkedIn || user?.role === 'admin') && (() => {
                                                        const dateParts = booking.checkIn.split('T')[0].split('-').map(Number);
                                                        const checkInTimeObj = new Date(dateParts[0], dateParts[1] - 1, dateParts[2], 0, 0, 0);
                                                        const isPastCheckInStart = new Date() >= checkInTimeObj || user?.role === 'admin';
                                                        return isPastCheckInStart && (
                                                            <button 
                                                                id={`btn-checkout-${booking.id}`}
                                                                onClick={() => setCheckoutTargetBooking(booking)}
                                                                className="w-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-extrabold py-3.5 px-4 rounded-xl transition-all flex justify-center items-center gap-2 border border-indigo-200 shadow-sm hover:scale-[1.01] active:scale-[0.99]"
                                                            >
                                                                🔔 Complete Electronic Check-out
                                                            </button>
                                                        );
                                                    })()}
                                                </div>
                                            )}

                                            <div className="space-y-3 w-full">
                                                {/* If reservation is active (not cancelled and not checked out) */}
                                                {booking.paymentSchedule && booking.paymentSchedule.length > 0 && (
                                             <div className="mb-6 p-4 bg-indigo-50/40 border border-indigo-100 rounded-2xl text-left font-sans shadow-sm">
                                                 <h4 className="text-xs font-black uppercase text-indigo-950 tracking-wider mb-2.5 flex items-center gap-1.5">
                                                     📅 Active Lease Payment Schedule
                                                 </h4>
                                                 <div className="text-xs space-y-3">
                                                     {/* Security Deposit Info */}
                                                     <div className="flex justify-between items-center bg-white p-2.5 rounded-xl border border-indigo-50 shadow-sm text-[11px]">
                                                         <span className="font-semibold text-slate-700">Refundable Security Deposit</span>
                                                         <div className="text-right">
                                                             <span className="font-mono text-indigo-700 font-bold block">${(booking.securityDeposit || 0).toFixed(2)}</span>
                                                             <span className="text-[9px] uppercase tracking-wider text-emerald-600 font-bold bg-emerald-50 px-1.5 py-0.5 rounded">🔒 Locked & Safe</span>
                                                         </div>
                                                     </div>

                                                     {/* Plan Summary */}
                                                     <div className="flex justify-between items-center text-[11px] px-1 text-slate-650 font-semibold">
                                                         <span>Lease Payment Mode:</span>
                                                         <span className="text-indigo-600 uppercase font-black">{booking.paymentOption === 'full' ? 'In Full Upfront' : 'Month-To-Month'}</span>
                                                     </div>

                                                     {/* Schedule breakdown */}
                                                     <div className="space-y-2 border-t border-indigo-100/50 pt-2.5">
                                                         <span className="block text-[10px] uppercase font-bold tracking-wider text-slate-400">Installments Progress:</span>
                                                         {booking.paymentSchedule.map((p: any, idx: number) => {
                                                             const dueDateObj = new Date(p.dueDate + 'T12:00:00');
                                                             const alertDateObj = new Date(dueDateObj);
                                                             alertDateObj.setDate(alertDateObj.getDate() - 5);
                                                             const alertDateStr = alertDateObj.toLocaleDateString();
                                                             
                                                             return (
                                                                 <div key={idx} className="flex justify-between items-center bg-white/75 p-2 rounded-xl border border-slate-100 text-[11px] shadow-sm">
                                                                     <div>
                                                                         <span className="font-bold text-slate-800 block">{p.description}</span>
                                                                         <span className="text-[10px] text-slate-400 block font-mono">
                                                                             Due Date: {p.dueDate}
                                                                             {p.status !== 'paid' && p.amount > 0 && ` (Alert: ${alertDateStr})`}
                                                                         </span>
                                                                     </div>
                                                                     <div className="text-right">
                                                                         <span className="font-mono text-slate-800 font-bold block">${p.amount.toFixed(2)}</span>
                                                                         <span className={`inline-block text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-black mt-0.5 ${
                                                                             p.status === 'paid' || p.amount === 0
                                                                                 ? 'text-emerald-700 bg-emerald-50' 
                                                                                 : 'text-amber-700 bg-amber-50'
                                                                         }`}>
                                                                             {p.status === 'paid' || p.amount === 0 ? '✓ Paid' : 'Pending'}
                                                                         </span>
                                                                     </div>
                                                                 </div>
                                                             );
                                                         })}
                                                     </div>

                                                     {/* Remaining Balance Summary */}
                                                     {booking.paymentOption === 'monthly' && (
                                                         <div className="pt-2.5 border-t border-indigo-100/50 flex justify-between items-center text-xs font-bold text-slate-800 px-1">
                                                             <span>Remaining Lease Balance:</span>
                                                             <span className="font-mono text-indigo-600">
                                                                 ${booking.paymentSchedule
                                                                     .filter((p: any) => p.status !== 'paid')
                                                                     .reduce((sum: number, p: any) => sum + p.amount, 0)
                                                                     .toFixed(2)}
                                                             </span>
                                                         </div>
                                                     )}
                                                 </div>
                                             </div>
                                         )}

                                         {booking.status !== 'cancelled' && !booking.checkedOut && (
                                                    <div className="flex flex-col gap-3">
                                                         {/* Check-Out Reminders Toggle Settings */}
                                                         <div id={`reminder-prefs-${booking.id}`} className="p-4 bg-slate-50 border border-slate-200/50 rounded-2xl flex flex-col gap-2.5">
                                                             <div className="flex items-center justify-between">
                                                                 <span className="text-xs font-bold uppercase text-slate-600 tracking-wider flex items-center gap-2">
                                                                     🔔 Check-Out Alerts & Reminders
                                                                 </span>
                                                                 <button
                                                                     id={`toggle-reminder-${booking.id}`}
                                                                     onClick={async () => {
                                                                         const currentSetting = booking.checkoutRemindersEnabled !== false;
                                                                         const newSetting = !currentSetting;
                                                                         try {
                                                                             await updateDoc(doc(db, 'bookings', booking.id), {
                                                                                 checkoutRemindersEnabled: newSetting,
                                                                                 updatedAt: serverTimestamp()
                                                                             });
                                                                             // Update local state
                                                                             setBookings(prev => prev.map(b => b.id === booking.id ? { ...b, checkoutRemindersEnabled: newSetting } : b));
                                                                         } catch (e: any) {
                                                                             alert('Error saving notification preferences: ' + e.message);
                                                                         }
                                                                     }}
                                                                     className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                                                                         (booking.checkoutRemindersEnabled !== false) ? "bg-indigo-600" : "bg-slate-300"
                                                                     }`}
                                                                 >
                                                                     <span
                                                                         className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                                                                             (booking.checkoutRemindersEnabled !== false) ? "translate-x-5" : "translate-x-0"
                                                                         }`}
                                                                     />
                                                                 </button>
                                                             </div>
                                                             <p className="text-[11px] text-slate-500 leading-relaxed font-medium">
                                                                 Receive automatic email and SMS reminders 12 hours, 2 hours, and 1 hour before scheduled 11:00 AM check-out. Toggling this will instantly enable or disable these smart alerts.
                                                             </p>
                                                             {(booking.checkoutRemindersEnabled !== false) && (
                                                                 <div className="flex flex-wrap gap-2 pt-1 border-t border-slate-200/50">
                                                                     <span className={`text-[9px] font-extrabold px-2 py-0.5 rounded border uppercase tracking-wider ${booking.sent12hReminder ? "bg-slate-200 text-slate-500 border-slate-300" : "bg-indigo-50 text-indigo-700 border-indigo-150/40 animate-pulse"}`}>
                                                                         {booking.sent12hReminder ? "Sent 12h" : "Pending 12h"}
                                                                     </span>
                                                                     <span className={`text-[9px] font-extrabold px-2 py-0.5 rounded border uppercase tracking-wider ${booking.sent2hReminder ? "bg-slate-200 text-slate-500 border-slate-300" : "bg-indigo-50 text-indigo-700 border-indigo-150/40 animate-pulse"}`}>
                                                                         {booking.sent2hReminder ? "Sent 2h" : "Pending 2h"}
                                                                     </span>
                                                                     <span className={`text-[9px] font-extrabold px-2 py-0.5 rounded border uppercase tracking-wider ${booking.sent1hReminder ? "bg-slate-200 text-slate-500 border-slate-300" : "bg-indigo-50 text-indigo-700 border-indigo-150/40 animate-pulse"}`}>
                                                                         {booking.sent1hReminder ? "Sent 1h" : "Pending 1h"}
                                                                     </span>
                                                                 </div>
                                                             )}
                                                         </div>

                                                         {canEditDates && (
                                                            <button 
                                                                onClick={() => setEditingBooking(booking)}
                                                                className="w-full bg-white border-2 border-indigo-100 text-indigo-600 hover:bg-indigo-50 hover:border-indigo-200 font-bold py-3.5 rounded-xl transition-colors flex justify-center items-center gap-2 shadow-sm"
                                                            >
                                                                <Edit3 size={18} /> Edit Booking Dates
                                                            </button>
                                                        )}
                                                        {canCancel ? (
                                                            <button 
                                                                onClick={() => handleCancel(booking)}
                                                                className="w-full bg-white border-2 border-rose-100 text-rose-600 hover:bg-rose-50 hover:border-rose-200 font-bold py-3.5 rounded-xl transition-colors flex justify-center items-center gap-2 shadow-sm"
                                                            >
                                                                <XCircle size={18} /> Cancel Booking
                                                            </button>
                                                        ) : (
                                                            <div className={`text-xs font-semibold px-4 py-3 rounded-xl border text-center ${isCheckoutToday ? "text-rose-600 bg-rose-50 border-rose-100/10 font-bold" : "text-amber-600 bg-amber-50/10 border-amber-100/20"}`}>
                                                                {isCheckoutToday ? "⚠️ Lock applied: You cannot modify check-in or check-out dates on your scheduled check-out date today." : "⚠️ Same-day booking: Cancellation is forfeited, but you can still modify check-in/check-out dates above."}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Cancelled status display */}
                                                {booking.status === 'cancelled' && (
                                                    <div className="text-sm font-bold text-slate-500 bg-slate-50 px-4 py-3 rounded-xl border border-slate-200 text-center">
                                                        Reservation Cancelled
                                                    </div>
                                                )}

                                                {/* Checked out status display */}
                                                {booking.checkedIn && !booking.checkedOut && (
                                             <div className="mb-6 p-4 bg-emerald-50 border border-emerald-100 rounded-2xl shadow-inner text-slate-700 space-y-2">
                                                 <h4 className="text-[11px] font-extrabold text-emerald-800 uppercase tracking-widest flex items-center gap-1.5">
                                                     <CheckCircle size={12} className="text-emerald-500" /> Electronic Check-In Confirmed
                                                 </h4>
                                                 <p className="text-xs text-slate-600">
                                                     Checked in successfully on <strong>{booking.checkedInAt ? new Date(booking.checkedInAt).toLocaleDateString() : 'N/A'}</strong> at <strong>{booking.checkedInAt ? new Date(booking.checkedInAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'N/A'}</strong>. Your SmartLock entry PIN codes are active, and our property management team has been notified of your safe arrival.
                                                 </p>
                                             </div>
                                         )}

                                         {booking.checkedOut && (
                                                    <div className="text-sm font-bold text-indigo-700 bg-indigo-50 px-4 py-3 rounded-xl border border-indigo-100 text-center">
                                                        Checked Out Successfully
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
                    </>
                )}
            </main>

            {editingBooking && (
                <div className="fixed inset-0 bg-slate-900/50 z-50 overflow-y-auto flex items-start justify-center pt-20 pb-20 px-4">
                    <div className="bg-white rounded-3xl overflow-hidden w-full max-w-6xl shadow-2xl">
                        <div className="flex justify-between items-center p-6 border-b border-slate-100">
                            <h2 className="text-2xl font-bold text-slate-800">Edit Booking Dates</h2>
                            <button onClick={() => setEditingBooking(null)} className="p-2 bg-slate-100 text-slate-500 hover:bg-rose-100 hover:text-rose-600 rounded-full transition-colors">
                                <X size={20} />
                            </button>
                        </div>
                        <div className="p-6 bg-slate-50">
                            <Calendar 
                                key={editingBooking.id}
                                propertyId={editingBooking.propertyId} 
                                property={editingBooking.property || undefined}
                                isEditMode={true}
                                editingBookingId={editingBooking.id}
                                initialCheckIn={editingBooking.checkIn}
                                initialCheckOut={editingBooking.checkOut}
                                initialSelectedRoom={editingBooking.selectedBedroom}
                                initialSelectedRooms={editingBooking.selectedBedrooms || []}
                                initialDailySelections={editingBooking.dailySelections || null}
                                onSaveEdit={handleSaveEdit}
                                onCancelEdit={() => setEditingBooking(null)}
                            />
                        </div>
                    </div>
                </div>
            )}

            {stripeRedirectUrl && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl p-8 max-w-md w-full shadow-2xl border border-slate-100 flex flex-col gap-6 text-center animate-in fade-in-50 zoom-in-95 duration-200">
                        <div className="w-16 h-16 bg-indigo-50 text-indigo-600 rounded-full flex items-center justify-center mx-auto animate-bounce">
                            <span className="text-2xl">⚡</span>
                        </div>
                        <div className="space-y-2">
                            <h3 className="text-xl font-extrabold tracking-tight text-slate-800">Additional Payment Required</h3>
                            <p className="text-sm text-slate-500 leading-relaxed">
                                Your booking modification requires an additional payment. A secure Stripe checkout session has been created. If it did not open in a new tab automatically, click the button below to complete the payment.
                            </p>
                        </div>
                        
                        <a
                            href={stripeRedirectUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex w-full bg-indigo-600 hover:bg-indigo-500 text-white py-4 rounded-2xl font-bold justify-center items-center gap-2 text-base transition-colors shadow-md cursor-pointer animate-pulse"
                        >
                            <span>Proceed to Payment</span>
                            <span>🚀</span>
                        </a>
                        
                        <button
                            type="button"
                            onClick={() => setStripeRedirectUrl(null)}
                            className="text-xs text-slate-400 hover:text-slate-600 underline cursor-pointer"
                        >
                            Close this message
                        </button>
                    </div>
                </div>
            )}

            {checkoutTargetBooking && (
                <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl overflow-hidden w-full max-w-lg shadow-2xl border border-slate-100 animate-duration-150">
                        <div className="flex justify-between items-center p-6 border-b border-slate-100">
                            <h2 className="text-xl font-bold text-slate-900">Confirm Electronic Check-Out</h2>
                            <button 
                                onClick={() => setCheckoutTargetBooking(null)} 
                                className="p-2 bg-slate-100 text-slate-500 hover:bg-slate-200 rounded-full transition-colors"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        <div className="p-6 bg-slate-50 space-y-4">
                            <div className="bg-white border border-slate-200 p-4 rounded-2xl shadow-sm text-slate-700">
                                <h3 className="font-bold text-slate-900 text-sm mb-2">{checkoutTargetBooking.propertyName}</h3>
                                <div className="grid grid-cols-2 gap-4 text-xs">
                                    <div>
                                        <span className="block text-slate-400 font-bold uppercase tracking-wider text-[10px]">Check Out Date</span>
                                        <span className="font-semibold text-slate-700">{checkoutTargetBooking.checkOut}</span>
                                    </div>
                                    <div>
                                        <span className="block text-slate-400 font-bold uppercase tracking-wider text-[10px]">Required Time</span>
                                        <span className="font-semibold text-indigo-600">By 11:00 AM</span>
                                    </div>
                                </div>
                            </div>

                            {(() => {
                                const getEstCheckoutDeadline = (dateStr: string): Date => {
                                  const [year, month, day] = dateStr.split("-").map(Number);
                                  const utcDate = new Date(Date.UTC(year, month - 1, day, 11, 0, 0));
                                  const formatter = new Intl.DateTimeFormat("en-US", {
                                    timeZone: "America/New_York",
                                    hour: "numeric",
                                    hour12: false,
                                  });
                                  const formattedHour = parseInt(formatter.format(utcDate), 10);
                                  const hourDiff = 11 - formattedHour;
                                  return new Date(utcDate.getTime() + hourDiff * 60 * 60 * 1000);
                                };

                                const checkoutDeadline = getEstCheckoutDeadline(checkoutTargetBooking.checkOut);
                                const now = new Date();
                                const isLate = now > checkoutDeadline;
                                let overdueHours = 0;
                                let computedLateFee = 0;
                                if (isLate) {
                                  overdueHours = Math.ceil((now.getTime() - checkoutDeadline.getTime()) / (1000 * 60 * 60));
                                  const rate = (globalSettings?.lateCheckoutFeePercent !== undefined ? globalSettings.lateCheckoutFeePercent : 5) / 100;
                                  computedLateFee = Math.round(overdueHours * checkoutTargetBooking.totalPrice * rate);
                                }

                                return (
                                    <div className="space-y-4">
                                        <div className="bg-white border border-slate-200 p-4 rounded-2xl shadow-sm text-xs">
                                            <span className="block text-slate-400 font-bold uppercase tracking-wider text-[10px] mb-1">Your Check-Out Time</span>
                                            <span className="font-semibold text-slate-800 text-sm">{now.toLocaleDateString()} at {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                        </div>

                                        {isLate ? (
                                            <div className="bg-rose-50 border border-rose-200 text-rose-800 p-4 rounded-2xl space-y-2">
                                                <div className="flex items-center gap-2 font-bold text-sm text-rose-900">
                                                    <AlertCircle size={16} /> 
                                                    Late Check-Out Detected
                                                </div>
                                                <p className="text-xs">
                                                    The check-out deadline was 11:00 AM on {checkoutTargetBooking.checkOut}. You are checking out <strong>{overdueHours} hour(s) late</strong>.
                                                </p>
                                                <p className="text-xs bg-rose-100 p-2 rounded-xl font-bold mt-1 text-rose-900 flex justify-between">
                                                    <span>Late Fee Accrued ({globalSettings?.lateCheckoutFeePercent || 5}% input rate/hr):</span>
                                                    <span>${(computedLateFee / 100).toFixed(2)}</span>
                                                </p>
                                                <p className="text-[10px] text-rose-600 italic">
                                                    Fee will be automatically calculated on the server and appended to your Final booking total.
                                                </p>
                                            </div>
                                        ) : (
                                            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-4 rounded-2xl space-y-1">
                                                <div className="flex items-center gap-2 font-bold text-sm text-emerald-950">
                                                    <CheckCircle size={16} className="text-emerald-500" /> 
                                                    On-Time Check-Out
                                                </div>
                                                <p className="text-xs">
                                                    You are checking out before the 11:00 AM deadline. No late checkout fee will be applied to your account.
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            <p className="text-xs text-slate-500 text-center px-4 leading-relaxed">
                                Complete your electronic check-out now to release your digital room keys. Property managers will be alerted for cleaning and maintenance.
                            </p>
                        </div>
                        <div className="p-6 bg-white border-t border-slate-100 flex gap-4">
                            <button 
                                onClick={() => setCheckoutTargetBooking(null)}
                                className="flex-1 border-2 border-slate-200 text-slate-600 hover:bg-slate-50 py-3 rounded-xl font-bold transition-colors"
                            >
                                Cancel
                            </button>
                            <button 
                                onClick={() => executeCheckout(checkoutTargetBooking.id)}
                                disabled={checkoutProcessing}
                                className="flex-1 bg-indigo-600 text-white hover:bg-indigo-500 py-3 rounded-xl font-bold transition-all shadow-md flex justify-center items-center gap-2 disabled:opacity-50"
                            >
                                {checkoutProcessing ? (
                                    <>
                                        <Loader2 size={18} className="animate-spin" />
                                        Processing...
                                    </>
                                ) : (
                                    "Confirm Check-out"
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <LegalFooter />
        </div>
    );
};
