/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { Home } from './pages/Home';
import { PropertyDetail } from './pages/PropertyDetail';
import { Checkout } from './pages/Checkout';
import { Confirmation } from './pages/Confirmation';
import { AdminDashboard } from './pages/AdminDashboard';
import { MyBookings } from './pages/MyBookings';
import { OptIn } from './pages/OptIn';
import { PrivacyPolicy } from './pages/PrivacyPolicy';
import { TermsOfService } from './pages/TermsOfService';
import { Itinerary } from './pages/Itinerary';
import { FAQ } from './pages/FAQ';
import { PayInvoice } from './pages/PayInvoice';
import { Reviews } from './pages/Reviews';
import { Survey } from './pages/Survey';
import { AlertsAndEvents } from './pages/AlertsAndEvents';
import { DeviceSettings } from './pages/DeviceSettings';
import { HelpModal } from './components/HelpModal';
import { InactivityGuard } from './components/InactivityGuard';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
           <Route path="/" element={<Home />} />
           <Route path="/property/:id" element={<PropertyDetail />} />
           <Route path="/checkout" element={<Checkout />} />
           <Route path="/confirmation" element={<Confirmation />} />
           <Route path="/itinerary/:id" element={<Itinerary />} />
           <Route path="/admin" element={<AdminDashboard />} />
           <Route path="/my-bookings" element={<MyBookings />} />
           <Route path="/device-settings" element={<DeviceSettings />} />
           <Route path="/devices" element={<DeviceSettings />} />
           <Route path="/pay-invoice/:bookingId" element={<PayInvoice />} />
           <Route path="/pay-invoice" element={<PayInvoice />} />
           <Route path="/reviews" element={<Reviews />} />
           <Route path="/survey" element={<Survey />} />
           <Route path="/survey/:id" element={<Survey />} />
           <Route path="/alerts-and-events" element={<AlertsAndEvents />} />
           <Route path="/events" element={<AlertsAndEvents />} />
           <Route path="/opt-in" element={<OptIn />} />
           <Route path="/privacy" element={<PrivacyPolicy />} />
           <Route path="/terms" element={<TermsOfService />} />
           <Route path="/faq" element={<FAQ />} />
           <Route path="*" element={<Home />} />
        </Routes>
        <InactivityGuard />
        <HelpModal />
      </BrowserRouter>
    </AuthProvider>
  );
}
