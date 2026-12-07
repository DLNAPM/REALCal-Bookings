import React, { useState, useEffect, useMemo } from 'react';
import {
  FileText,
  Briefcase,
  UserCheck,
  DollarSign,
  Calendar,
  Download,
  Printer,
  Mail,
  Save,
  CheckCircle2,
  Trash2,
  Edit3,
  Plus,
  Loader2,
  AlertCircle,
  X,
  Building2,
  Search,
  RefreshCw,
  ShieldCheck,
  Send,
  Lock,
  Unlock,
  MapPin
} from 'lucide-react';
import { Property, PropertyManager } from '../types';
import { KNOWN_PROPERTY_PROFILES } from '../data/propertyLocations';
import { cn } from '../lib/utils';

export type OfferDocumentType = 'offer_letter' | 'employment_document' | 'proof_of_employment';
export type PayRateUnit =
  | 'hourly'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
  | 'annual'
  | 'per_booking'
  | 'percentage';

export interface PropertyManagerOfferDoc {
  id: string;
  referenceNumber: string;
  documentType: OfferDocumentType;
  status: 'draft' | 'issued';
  documentDate: string;
  expirationDate: string;
  offerAcceptedDate?: string;
  propertyManagerId: string;
  fullLegalName: string;
  managerEmail: string;
  managerPhone: string;
  streetAddress: string;
  cityStateZip: string;
  jobTitle: string;
  employmentClassification: string;
  employmentStatus?: string;
  institutionName?: string;
  includeCompensationInProof?: boolean;
  includeVerificationClosingInProof?: boolean;
  assignedPropertyName: string;
  startDate: string;
  agreementEndDate?: string;
  workSchedule: string;
  payRateAmount: number;
  payRateUnit: PayRateUnit;
  paySchedule: string;
  bonusAndBenefits: string;
  dutiesText: string;
  additionalTerms: string;
  signatoryName: string;
  signatoryPhone: string;
  signatoryEmail: string;
  companyAddress: string;
  lastEmailedAt?: string | null;
  lastEmailedTo?: string | null;
  lastUnlockedAt?: string | null;
  lastUnlockedReason?: string | null;
  lastUnlockedBy?: string | null;
  unlockHistory?: {
    unlockedAt: string;
    unlockedBy: string;
    reason: string;
    previousReferenceNumber: string;
  }[];
  createdAt?: string;
  updatedAt?: string;
}

interface AdminOfferLettersProps {
  currentUser: { email?: string; displayName?: string; role?: string } | null;
  properties: Property[];
  propertyManagers: PropertyManager[];
  ceoName?: string;
  pmName?: string;
  defaultLeadershipPhone?: string;
  defaultLeadershipEmail?: string;
  defaultCompanyAddress?: string;
}

const DEFAULT_COMPANY_ADDRESS = '2844 Stonewall Tell Rd, Atlanta, GA 30331';

const LEADERSHIP_ROLE_WORDS = new Set([
  'ceo', 'pm', 'cfo', 'coo', 'cto', 'vp', 'svp', 'evp', 'avp',
  'admin', 'administrator', 'manager', 'mgr', 'property', 'management',
  'housing', 'director', 'president', 'founder', 'owner', 'co-founder',
  'lead', 'senior', 'sr', 'jr', 'ii', 'iii', 'iv', 'mr', 'mrs', 'ms',
  'miss', 'dr', 'prof', 'inactive', 'active', 'agent', 'broker',
  'coordinator', 'supervisor', 'executive', 'officer', 'chief', 'partner',
  'associates', 'associate', 'saved', 'leadership'
]);

const extractFirstLastName = (raw?: string): string => {
  const cleaned = (raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[-–—|,/:]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !LEADERSHIP_ROLE_WORDS.has(t.replace(/\./g, '').toLowerCase()));
  if (tokens.length === 0) return '';
  if (tokens.length === 1) return tokens[0];
  return `${tokens[0]} ${tokens[tokens.length - 1]}`;
};

const formatPhoneDisplay = (raw?: string, fallback = '404-910-3194'): string => {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    return `${digits.slice(1, 4)}-${digits.slice(4, 7)}-${digits.slice(7, 11)}`;
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
  }
  return trimmed;
};

const PAY_RATE_UNIT_LABELS: Record<PayRateUnit, string> = {
  hourly: 'per hour',
  weekly: 'per week',
  biweekly: 'bi-weekly',
  monthly: 'per month',
  annual: 'per year (Annual Salary)',
  per_booking: 'per managed booking',
  percentage: '% of gross rental revenue',
};

const CLASSIFICATION_OPTIONS = [
  'Full-Time Employee (W-2)',
  'Part-Time Employee (W-2)',
  'Independent Contractor (1099)',
  'Commission / Management Agreement',
];

const EMPLOYMENT_STATUS_OPTIONS = [
  'Active / Currently Employed',
  'Active Contractor / Under Contract',
  'Part-Time / Active Staff',
  'Former Employee / Completed Term',
  'Leave of Absence',
];

const PAY_SCHEDULE_OPTIONS = [
  'Bi-Weekly (Every Two Weeks)',
  'Semi-Monthly (1st & 15th)',
  'Weekly',
  'Monthly',
  'Upon Guest Check-Out / Settlement',
];

const DEFAULT_PM_DUTIES = [
  'Oversee day-to-day guest hospitality, check-in/check-out readiness, and smart-lock access management.',
  'Coordinate housekeeping, turnover inspections, preventive filter/battery maintenance, and vendor repairs.',
  'Manage guest communications promptly and uphold C&SH Group Properties quality, safety, and quiet-hours standards.',
  'Maintain accurate occupancy, incident, and property condition reporting in the Admin Portal.',
].join('\n');

function getDocumentTypeMeta(docType: OfferDocumentType) {
  if (docType === 'proof_of_employment') {
    return {
      label: 'Proof of Employment',
      heading: 'OFFICIAL PROOF OF EMPLOYMENT',
      filePrefix: 'Proof-of-Employment',
      refPrefix: 'POE',
    };
  }
  if (docType === 'employment_document') {
    return {
      label: 'Employment Document',
      heading: 'OFFICIAL EMPLOYMENT DOCUMENT',
      filePrefix: 'Employment-Document',
      refPrefix: 'EMP',
    };
  }
  return {
    label: 'Offer Letter',
    heading: 'OFFICIAL OFFER OF EMPLOYMENT',
    filePrefix: 'Offer-Letter',
    refPrefix: 'OFFER',
  };
}

export function formatOfferedPayRate(amount: number, unit: PayRateUnit): string {
  const numeric = Number(amount);
  if (!isFinite(numeric) || numeric <= 0) return 'Not Specified';
  if (unit === 'percentage') {
    const pct = Number.isInteger(numeric) ? numeric.toString() : numeric.toFixed(2).replace(/\.?0+$/, '');
    return `${pct}% of gross rental revenue`;
  }
  const formatted = numeric.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${formatted} ${PAY_RATE_UNIT_LABELS[unit] || ''}`.trim();
}

function formatReadableDate(dateStr?: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '—';
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function getTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getDateOffsetIso(daysFromToday: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysFromToday);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function generateReferenceNumber(docType: OfferDocumentType): string {
  const year = new Date().getFullYear();
  const num = Math.floor(100000 + Math.random() * 900000);
  return `${getDocumentTypeMeta(docType).refPrefix}-${year}-${num}`;
}

function escapeHtmlClient(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const AdminOfferLetters: React.FC<AdminOfferLettersProps> = ({
  currentUser,
  properties,
  propertyManagers,
  ceoName,
  pmName,
  defaultLeadershipPhone,
  defaultLeadershipEmail,
  defaultCompanyAddress,
}) => {
  const [subTab, setSubTab] = useState<'studio' | 'directory'>('studio');
  const [documents, setDocuments] = useState<PropertyManagerOfferDoc[]>([]);
  const [loadingDocs, setLoadingDocs] = useState<boolean>(true);
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [documentType, setDocumentType] = useState<OfferDocumentType>('offer_letter');
  const [referenceNumber, setReferenceNumber] = useState<string>(() => generateReferenceNumber('offer_letter'));
  const [status, setStatus] = useState<'draft' | 'issued'>('draft');
  const [documentDate, setDocumentDate] = useState<string>(() => getTodayIso());
  const [expirationDate, setExpirationDate] = useState<string>(() => getDateOffsetIso(7));
  const [offerAcceptedDate, setOfferAcceptedDate] = useState<string>(() => getTodayIso());

  const [propertyManagerId, setPropertyManagerId] = useState<string>('');
  const [fullLegalName, setFullLegalName] = useState<string>('');
  const [managerEmail, setManagerEmail] = useState<string>('');
  const [managerPhone, setManagerPhone] = useState<string>('');
  const [streetAddress, setStreetAddress] = useState<string>('');
  const [cityStateZip, setCityStateZip] = useState<string>('');

  const [jobTitle, setJobTitle] = useState<string>('Property Manager');
  const [employmentClassification, setEmploymentClassification] = useState<string>(CLASSIFICATION_OPTIONS[0]);
  const [employmentStatus, setEmploymentStatus] = useState<string>(EMPLOYMENT_STATUS_OPTIONS[0]);
  const [institutionName, setInstitutionName] = useState<string>('');
  const [includeCompensationInProof, setIncludeCompensationInProof] = useState<boolean>(false);
  const [includeVerificationClosingInProof, setIncludeVerificationClosingInProof] = useState<boolean>(true);
  const [assignedPropertyName, setAssignedPropertyName] = useState<string>('All Managed Properties (Portfolio-Wide)');
  const [startDate, setStartDate] = useState<string>(() => getDateOffsetIso(14));
  const [agreementEndDate, setAgreementEndDate] = useState<string>(() => getDateOffsetIso(379));
  const [workSchedule, setWorkSchedule] = useState<string>('Full-Time · Flexible On-Call Hospitality Coverage');

  const [payRateInput, setPayRateInput] = useState<string>('28.00');
  const [payRateUnit, setPayRateUnit] = useState<PayRateUnit>('hourly');
  const [paySchedule, setPaySchedule] = useState<string>(PAY_SCHEDULE_OPTIONS[0]);
  const [bonusAndBenefits, setBonusAndBenefits] = useState<string>('');
  const [dutiesText, setDutiesText] = useState<string>(DEFAULT_PM_DUTIES);
  const [additionalTerms, setAdditionalTerms] = useState<string>('');

  const defaultSignatory = useMemo(() => {
    const cleanCeo = extractFirstLastName(ceoName);
    const cleanPm = extractFirstLastName(pmName);
    const cleanUser = extractFirstLastName(currentUser?.displayName);
    return cleanCeo || cleanPm || cleanUser || 'Management Leadership';
  }, [ceoName, pmName, currentUser?.displayName]);

  const resolvedDefaultCompanyAddress = useMemo(
    () => (defaultCompanyAddress || '').trim() || DEFAULT_COMPANY_ADDRESS,
    [defaultCompanyAddress]
  );

  const [signatoryName, setSignatoryName] = useState<string>(defaultSignatory);
  const [signatoryPhone, setSignatoryPhone] = useState<string>(() =>
    formatPhoneDisplay(defaultLeadershipPhone, '404-910-3194')
  );
  const [signatoryEmail, setSignatoryEmail] = useState<string>(
    defaultLeadershipEmail || 'candsh@cashgroupproperties.com'
  );
  const [companyAddress, setCompanyAddress] = useState<string>(resolvedDefaultCompanyAddress);

  const isFinalized = status === 'issued';

  useEffect(() => {
    if (!editingId && defaultSignatory && signatoryName === 'Management Leadership') {
      setSignatoryName(defaultSignatory);
    }
  }, [defaultSignatory, editingId, signatoryName]);

  useEffect(() => {
    if (!editingId && defaultCompanyAddress?.trim() && companyAddress === DEFAULT_COMPANY_ADDRESS) {
      setCompanyAddress(defaultCompanyAddress.trim());
    }
  }, [defaultCompanyAddress, editingId, companyAddress]);

  // Action states
  const [saving, setSaving] = useState<boolean>(false);
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Email modal state
  const [emailModalDoc, setEmailModalDoc] = useState<PropertyManagerOfferDoc | null>(null);
  const [emailTo, setEmailTo] = useState<string>('');
  const [emailCc, setEmailCc] = useState<string>('candsh@cashgroupproperties.com');
  const [emailCustomNote, setEmailCustomNote] = useState<string>('');
  const [sendingEmail, setSendingEmail] = useState<boolean>(false);

  // Unlock finalized document modal state
  const [unlockModalDoc, setUnlockModalDoc] = useState<PropertyManagerOfferDoc | null>(null);
  const [unlockReason, setUnlockReason] = useState<string>('');
  const [unlocking, setUnlocking] = useState<boolean>(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [currentUnlockReasonNote, setCurrentUnlockReasonNote] = useState<string | null>(null);
  const [currentUnlockedAt, setCurrentUnlockedAt] = useState<string | null>(null);

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      'x-user-email': currentUser?.email || '',
      'x-user-role': currentUser?.role || 'admin',
    }),
    [currentUser?.email, currentUser?.role]
  );

  const propertyOptions = useMemo(() => {
    const names = new Set<string>(['All Managed Properties (Portfolio-Wide)']);
    properties.forEach((p) => {
      if (p.name?.trim()) names.add(p.name.trim());
    });
    KNOWN_PROPERTY_PROFILES.forEach((kp) => {
      if (kp.name?.trim()) names.add(kp.name.trim());
    });
    return Array.from(names);
  }, [properties]);

  const loadDocuments = async () => {
    setLoadingDocs(true);
    try {
      const res = await fetch('/api/offer-letters', { headers: authHeaders });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data?.success && Array.isArray(data.documents)) {
        setDocuments(data.documents);
      }
    } catch (err) {
      console.warn('Could not load Property Manager offer letters:', err);
    } finally {
      setLoadingDocs(false);
    }
  };

  useEffect(() => {
    if (currentUser?.email) {
      loadDocuments();
    }
  }, [currentUser?.email]);

  const handleSelectPropertyManager = (selectedId: string) => {
    setPropertyManagerId(selectedId);
    const pm = propertyManagers.find((m) => m.id === selectedId);
    if (pm) {
      setFullLegalName(pm.name || '');
      setManagerEmail(pm.email || '');
      setManagerPhone(pm.phone || '');
    }
    setFeedback(null);
  };

  const handleDocumentTypeChange = (nextType: OfferDocumentType) => {
    setDocumentType(nextType);
    if (!editingId && !isFinalized && /^(OFFER|EMP|POE)-\d{4}-\d{6}$/.test(referenceNumber.trim())) {
      setReferenceNumber(generateReferenceNumber(nextType));
    }
    if (!editingId && nextType === 'proof_of_employment') {
      // Contract end date is optional for Proof of Employment; clear default future date unless user sets one
      setAgreementEndDate('');
    } else if (!editingId && nextType === 'employment_document' && !agreementEndDate) {
      setAgreementEndDate(getDateOffsetIso(379));
    }
  };

  const resetForm = (nextType: OfferDocumentType = 'offer_letter') => {
    setEditingId(null);
    setDocumentType(nextType);
    setReferenceNumber(generateReferenceNumber(nextType));
    setStatus('draft');
    setDocumentDate(getTodayIso());
    setExpirationDate(getDateOffsetIso(7));
    setOfferAcceptedDate(getTodayIso());
    setPropertyManagerId('');
    setFullLegalName('');
    setManagerEmail('');
    setManagerPhone('');
    setStreetAddress('');
    setCityStateZip('');
    setJobTitle('Property Manager');
    setEmploymentClassification(CLASSIFICATION_OPTIONS[0]);
    setEmploymentStatus(EMPLOYMENT_STATUS_OPTIONS[0]);
    setInstitutionName('');
    setIncludeCompensationInProof(false);
    setIncludeVerificationClosingInProof(true);
    setAssignedPropertyName('All Managed Properties (Portfolio-Wide)');
    setStartDate(nextType === 'proof_of_employment' ? getTodayIso() : getDateOffsetIso(14));
    setAgreementEndDate(nextType === 'proof_of_employment' ? '' : getDateOffsetIso(379));
    setWorkSchedule('Full-Time · Flexible On-Call Hospitality Coverage');
    setPayRateInput('28.00');
    setPayRateUnit('hourly');
    setPaySchedule(PAY_SCHEDULE_OPTIONS[0]);
    setBonusAndBenefits('');
    setDutiesText(DEFAULT_PM_DUTIES);
    setAdditionalTerms('');
    setSignatoryName(defaultSignatory);
    setSignatoryPhone(formatPhoneDisplay(defaultLeadershipPhone, '404-910-3194'));
    setSignatoryEmail(defaultLeadershipEmail || 'candsh@cashgroupproperties.com');
    setCompanyAddress(resolvedDefaultCompanyAddress);
    setCurrentUnlockReasonNote(null);
    setCurrentUnlockedAt(null);
    setFeedback(null);
  };

  const loadIntoForm = (doc: PropertyManagerOfferDoc) => {
    setEditingId(doc.id);
    setDocumentType(doc.documentType);
    setReferenceNumber(doc.referenceNumber);
    setStatus(doc.status);
    setDocumentDate(doc.documentDate || getTodayIso());
    setExpirationDate(doc.expirationDate || getDateOffsetIso(7));
    setOfferAcceptedDate(doc.offerAcceptedDate || doc.documentDate || getTodayIso());
    setPropertyManagerId(doc.propertyManagerId || '');
    setFullLegalName(doc.fullLegalName || '');
    setManagerEmail(doc.managerEmail || '');
    setManagerPhone(doc.managerPhone || '');
    setStreetAddress(doc.streetAddress || '');
    setCityStateZip(doc.cityStateZip || '');
    setJobTitle(doc.jobTitle || 'Property Manager');
    setEmploymentClassification(doc.employmentClassification || CLASSIFICATION_OPTIONS[0]);
    setEmploymentStatus(doc.employmentStatus || EMPLOYMENT_STATUS_OPTIONS[0]);
    setInstitutionName(doc.institutionName || '');
    setIncludeCompensationInProof(Boolean(doc.includeCompensationInProof));
    setIncludeVerificationClosingInProof(
      doc.includeVerificationClosingInProof !== undefined ? Boolean(doc.includeVerificationClosingInProof) : true
    );
    setAssignedPropertyName(doc.assignedPropertyName || 'All Managed Properties (Portfolio-Wide)');
    setStartDate(doc.startDate || getDateOffsetIso(14));
    setAgreementEndDate(
      doc.agreementEndDate !== undefined
        ? doc.agreementEndDate
        : doc.documentType === 'proof_of_employment'
        ? ''
        : getDateOffsetIso(379)
    );
    setWorkSchedule(doc.workSchedule || '');
    setPayRateInput(doc.payRateAmount ? String(doc.payRateAmount) : '');
    setPayRateUnit(doc.payRateUnit || 'hourly');
    setPaySchedule(doc.paySchedule || PAY_SCHEDULE_OPTIONS[0]);
    setBonusAndBenefits(doc.bonusAndBenefits || '');
    setDutiesText(doc.dutiesText || DEFAULT_PM_DUTIES);
    setAdditionalTerms(doc.additionalTerms || '');
    setSignatoryName(doc.signatoryName || defaultSignatory);
    setSignatoryPhone(doc.signatoryPhone || formatPhoneDisplay(defaultLeadershipPhone, '404-910-3194'));
    setSignatoryEmail(doc.signatoryEmail || defaultLeadershipEmail || 'candsh@cashgroupproperties.com');
    setCompanyAddress((doc.companyAddress || '').trim() || resolvedDefaultCompanyAddress);
    setCurrentUnlockReasonNote(doc.lastUnlockedReason || null);
    setCurrentUnlockedAt(doc.lastUnlockedAt || null);
    setSubTab('studio');
    setFeedback(null);
  };

  const openUnlockModal = (docTarget?: PropertyManagerOfferDoc) => {
    const resolved =
      docTarget ||
      documents.find((d) => d.id === editingId) ||
      buildCurrentPayload();
    if (!resolved.id) {
      setFeedback({ type: 'error', text: 'Only saved finalized documents need to be unlocked.' });
      return;
    }
    setUnlockModalDoc(resolved);
    setUnlockReason('');
    setUnlockError(null);
  };

  const handleConfirmUnlock = async () => {
    if (!unlockModalDoc?.id) return;
    const trimmedReason = unlockReason.trim();
    if (trimmedReason.length < 5) {
      setUnlockError('Please enter a brief reason (at least 5 characters) explaining why this document is being unlocked.');
      return;
    }

    setUnlocking(true);
    setUnlockError(null);
    try {
      const res = await fetch(`/api/offer-letters/${encodeURIComponent(unlockModalDoc.id)}/unlock`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reason: trimmedReason }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to unlock finalized document.');
      }
      const unlocked: PropertyManagerOfferDoc = data.document;
      setDocuments((prev) => [unlocked, ...prev.filter((d) => d.id !== unlocked.id)]);
      loadIntoForm(unlocked);
      setUnlockModalDoc(null);
      setUnlockReason('');
      setFeedback({
        type: 'success',
        text: `Unlocked ${getDocumentTypeMeta(unlocked.documentType).label} (${unlocked.referenceNumber}) back to Draft so you can edit the Document Number / Name or other details. Recorded reason: "${trimmedReason}"`,
      });
    } catch (err: any) {
      setUnlockError(err.message || 'Unable to unlock document.');
    } finally {
      setUnlocking(false);
    }
  };

  const buildCurrentPayload = (overrideStatus?: 'draft' | 'issued'): PropertyManagerOfferDoc => {
    const parsedRate = parseFloat(String(payRateInput).replace(/[^0-9.]/g, ''));
    return {
      id: editingId || '',
      referenceNumber: referenceNumber.trim() || generateReferenceNumber(documentType),
      documentType,
      status: overrideStatus || status,
      documentDate,
      expirationDate,
      offerAcceptedDate,
      propertyManagerId,
      fullLegalName: fullLegalName.trim(),
      managerEmail: managerEmail.trim(),
      managerPhone: managerPhone.trim(),
      streetAddress: streetAddress.trim(),
      cityStateZip: cityStateZip.trim(),
      jobTitle: jobTitle.trim() || 'Property Manager',
      employmentClassification,
      employmentStatus,
      institutionName: institutionName.trim(),
      includeCompensationInProof,
      includeVerificationClosingInProof,
      assignedPropertyName,
      startDate,
      agreementEndDate,
      workSchedule: workSchedule.trim(),
      payRateAmount: isFinite(parsedRate) ? parsedRate : 0,
      payRateUnit,
      paySchedule,
      bonusAndBenefits: bonusAndBenefits.trim(),
      dutiesText: dutiesText.trim(),
      additionalTerms: additionalTerms.trim(),
      signatoryName: extractFirstLastName(signatoryName) || signatoryName.trim(),
      signatoryPhone: formatPhoneDisplay(signatoryPhone, '404-910-3194'),
      signatoryEmail: signatoryEmail.trim() || 'candsh@cashgroupproperties.com',
      companyAddress: companyAddress.trim() || resolvedDefaultCompanyAddress,
    };
  };

  const validatePayload = (payload: PropertyManagerOfferDoc): string | null => {
    if (!payload.fullLegalName || payload.fullLegalName.trim().length < 2) {
      return payload.documentType === 'proof_of_employment'
        ? 'Please select a Property Manager or enter the Staff Member\'s Full Legal Name.'
        : 'Please select a Property Manager and enter their Full Legal Name.';
    }
    const needsPayRate = payload.documentType !== 'proof_of_employment' || Boolean(payload.includeCompensationInProof);
    if (needsPayRate && (!payload.payRateAmount || payload.payRateAmount <= 0)) {
      return 'Please enter a valid offered Rate of Pay greater than 0.';
    }
    if (!payload.jobTitle) {
      return 'Please enter a Position / Job Title.';
    }
    if (payload.documentType === 'employment_document') {
      if (!payload.offerAcceptedDate) {
        return 'Please enter the Date the Offer was accepted.';
      }
      if (!payload.startDate || !payload.agreementEndDate) {
        return 'Please enter both the Current Employment Agreement Start Date and End Date.';
      }
      if (payload.agreementEndDate < payload.startDate) {
        return 'Employment Agreement End Date must be on or after the Start Date.';
      }
    }
    if (payload.documentType === 'proof_of_employment') {
      if (!payload.startDate) {
        return 'Please enter the Hiring Date for this Proof of Employment.';
      }
      if (payload.agreementEndDate && payload.agreementEndDate < payload.startDate) {
        return 'Employment / Contract End Date must be on or after the Hiring Date.';
      }
    }
    return null;
  };

  const handleSave = async (targetStatus: 'draft' | 'issued'): Promise<PropertyManagerOfferDoc | null> => {
    const payload = buildCurrentPayload(targetStatus);
    const validationErr = validatePayload(payload);
    if (validationErr) {
      setFeedback({ type: 'error', text: validationErr });
      return null;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/offer-letters', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to save document.');
      }
      const saved: PropertyManagerOfferDoc = data.document;
      setEditingId(saved.id);
      setReferenceNumber(saved.referenceNumber);
      setStatus(saved.status);
      setDocuments((prev) => [saved, ...prev.filter((d) => d.id !== saved.id)]);
      setFeedback({
        type: 'success',
        text:
          targetStatus === 'issued'
            ? `${getDocumentTypeMeta(saved.documentType).label} (${saved.referenceNumber}) finalized for ${saved.fullLegalName}. Ready to download PDF or email.`
            : `Draft saved (${saved.referenceNumber}) for ${saved.fullLegalName}.`,
      });
      return saved;
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Unable to save document.' });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadPdf = async (docOverride?: PropertyManagerOfferDoc) => {
    const target = docOverride || buildCurrentPayload();
    const validationErr = validatePayload(target);
    if (validationErr) {
      setFeedback({ type: 'error', text: validationErr });
      return;
    }

    setDownloadingPdf(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/offer-letters/pdf', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ document: target }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || 'Failed to generate PDF.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const docMeta = getDocumentTypeMeta(target.documentType);
      const safeName = target.fullLegalName.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
      const safeRef = (target.referenceNumber || docMeta.refPrefix)
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40) || docMeta.refPrefix;
      const filename = `${docMeta.filePrefix}-${safeName || 'Staff'}-${safeRef}.pdf`;
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setFeedback({
        type: 'success',
        text:
          target.documentType === 'proof_of_employment'
            ? `Downloaded official Proof of Employment PDF (${filename}) for ${target.fullLegalName} (${target.jobTitle}).`
            : `Downloaded official PDF (${filename}) containing ${target.fullLegalName}'s full legal name and offered rate of pay (${formatOfferedPayRate(target.payRateAmount, target.payRateUnit)}).`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to download PDF.' });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handlePrintPreview = () => {
    const target = buildCurrentPayload();
    const validationErr = validatePayload(target);
    if (validationErr) {
      setFeedback({ type: 'error', text: validationErr });
      return;
    }
    const payFormatted = formatOfferedPayRate(target.payRateAmount, target.payRateUnit);
    const isOffer = target.documentType === 'offer_letter';
    const isProof = target.documentType === 'proof_of_employment';
    const showProofComp = Boolean(target.includeCompensationInProof) && target.payRateAmount > 0;
    const docHeading = getDocumentTypeMeta(target.documentType).heading;
    const empStatus = (target.employmentStatus || EMPLOYMENT_STATUS_OPTIONS[0]).trim();
    const instName = (target.institutionName || '').trim();
    const endDateLabel = target.agreementEndDate
      ? formatReadableDate(target.agreementEndDate)
      : 'Ongoing / Active (No Scheduled End Date)';
    const dutiesList = target.dutiesText
      .split(/\r?\n/)
      .map((l) => l.replace(/^[•\-*\s]+/, '').trim())
      .filter(Boolean);

    const contactParts = isProof
      ? [
          instName ? `Prepared For: ${instName}` : 'Prepared For: To Whom It May Concern (Requesting Institution)',
          target.jobTitle ? `Title: ${target.jobTitle}` : '',
          target.managerEmail ? `Email: ${target.managerEmail}` : '',
          target.managerPhone ? `Phone: ${target.managerPhone}` : '',
        ].filter(Boolean)
      : [
          target.streetAddress,
          target.cityStateZip,
          target.managerEmail ? `Email: ${target.managerEmail}` : '',
          target.managerPhone ? `Phone: ${target.managerPhone}` : '',
        ].filter(Boolean);

    const printHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtmlClient(docHeading)} - ${escapeHtmlClient(target.fullLegalName)}</title>
  <style>
    @page { size: letter portrait; margin: 0.35in 0.45in; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: 'Georgia', serif;
      color: #0f172a;
      line-height: 1.35;
      font-size: 9.5pt;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page-sheet {
      width: 100%;
      min-height: 10.2in;
      max-height: 10.25in;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
    }
    .header {
      background: #0b192c;
      color: #ffffff;
      padding: 12px 18px;
      border-bottom: 3px solid #c9a86a;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      font-family: Arial, sans-serif;
    }
    .brand { font-size: 14.5pt; font-weight: 800; letter-spacing: 0.2px; }
    .sub-addr { font-size: 8.2pt; color: #e2e8f0; margin-top: 2px; font-weight: 600; }
    .sub { font-size: 7.8pt; color: #cbd5e1; margin-top: 2px; }
    .sub-conf { font-size: 6.8pt; color: #94a3b8; margin-top: 2px; letter-spacing: 0.5px; }
    .badge { text-align: right; max-width: 44%; }
    .badge-title { font-size: 7.6pt; font-weight: 800; color: #e2c285; letter-spacing: 0.8px; }
    .badge-ref { font-size: 9.2pt; font-weight: 700; font-family: monospace; margin-top: 2px; word-break: break-word; }
    .badge-date { font-size: 7.6pt; color: #cbd5e1; margin-top: 2px; }
    .section { margin-top: 10px; }
    .section p { margin: 0 0 6px 0; }
    .legal-box {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-left: 4px solid #0b192c;
      padding: 8px 12px;
      font-family: Arial, sans-serif;
    }
    .legal-label { font-size: 7pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.7px; color: #64748b; }
    .legal-name { font-size: 12.5pt; font-weight: 800; color: #0f172a; margin-top: 1px; }
    .legal-meta { font-size: 8pt; color: #475569; margin-top: 2px; }
    .comp-box {
      background: #eef2ff;
      border: 1px solid #c7d2fe;
      border-radius: 5px;
      overflow: hidden;
      margin-top: 10px;
      font-family: Arial, sans-serif;
    }
    .comp-banner { background: #1e1b4b; color: #ffffff; padding: 8px 14px; }
    .comp-title { font-size: 7pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.7px; color: #c7d2fe; }
    .comp-rate { font-size: 12.5pt; font-weight: 900; color: #ffffff; margin-top: 1px; }
    .comp-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px 16px;
      padding: 9px 14px;
      font-size: 8.3pt;
    }
    .comp-item { display: flex; gap: 6px; }
    .comp-item.full { grid-column: 1 / -1; }
    .comp-lbl { color: #475569; font-weight: 700; white-space: nowrap; }
    .comp-val { color: #0f172a; font-weight: 600; }
    .duties-title { font-family: Arial, sans-serif; font-size: 8.8pt; font-weight: 800; color: #0f172a; margin-bottom: 3px; }
    ul { margin: 3px 0 0 16px; padding: 0; }
    li { margin-bottom: 2.5px; font-size: 8.5pt; font-family: Arial, sans-serif; color: #1e293b; }
    .closing { margin-top: 10px; font-size: 9pt; color: #334155; }
    .sig-wrap { margin-top: 14px; page-break-inside: avoid; }
    .sig-table { width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 8.3pt; }
    .sig-table td { width: 48%; vertical-align: top; padding-right: 16px; }
    .sig-hdr { font-size: 7.5pt; font-weight: 800; color: #64748b; text-transform: uppercase; }
    .sig-line { border-bottom: 1px solid #334155; height: 22px; margin-bottom: 4px; }
    .verify-stamp {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-left: 3.5px solid #c9a86a;
      padding: 8px 10px;
      font-size: 7.8pt;
      color: #334155;
      line-height: 1.45;
    }
    .footer {
      margin-top: 10px;
      padding-top: 6px;
      border-top: 1px solid #e2e8f0;
      font-family: Arial, sans-serif;
      font-size: 7.2pt;
      color: #64748b;
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="page-sheet">
    <div>
      <div class="header">
        <div>
          <div class="brand">C&amp;SH Group Properties, LLC</div>
          ${target.companyAddress ? `<div class="sub-addr">${escapeHtmlClient(target.companyAddress)}</div>` : ''}
          <div class="sub">E: ${escapeHtmlClient(target.signatoryEmail)} &nbsp;|&nbsp; P: ${escapeHtmlClient(target.signatoryPhone)}</div>
          <div class="sub-conf">${isProof ? 'OFFICIAL INSTITUTIONAL EMPLOYMENT VERIFICATION RECORD' : 'CONFIDENTIAL HUMAN RESOURCES &amp; EMPLOYMENT RECORD'}</div>
        </div>
        <div class="badge">
          <div class="badge-title">${escapeHtmlClient(docHeading)}</div>
          <div class="badge-ref">${escapeHtmlClient(target.referenceNumber)}</div>
          <div class="badge-date">Issued: ${escapeHtmlClient(formatReadableDate(target.documentDate))}</div>
        </div>
      </div>

      <div class="section legal-box">
        <div class="legal-label">${isProof ? 'Employee / Staff Verification — Full Legal Name' : 'Property Manager — Full Legal Name'}</div>
        <div class="legal-name">${escapeHtmlClient(target.fullLegalName)}</div>
        ${contactParts.length > 0 ? `<div class="legal-meta">${escapeHtmlClient(contactParts.join('  •  '))}</div>` : ''}
      </div>

      <div class="section">
        <p>${isProof ? '<strong>To Whom It May Concern,</strong>' : `Dear <strong>${escapeHtmlClient(target.fullLegalName)}</strong>,`}</p>
        <p>
          ${
            isProof
              ? `This letter serves as official Proof of Employment for <strong>${escapeHtmlClient(target.fullLegalName)}</strong> with C&amp;SH Group Properties, LLC.${
                  instName ? ` This verification is issued at the request of <strong>${escapeHtmlClient(instName)}</strong>.` : ''
                } We confirm that <strong>${escapeHtmlClient(target.fullLegalName)}</strong> holds the title of <strong>${escapeHtmlClient(target.jobTitle)}</strong> (${escapeHtmlClient(target.employmentClassification)}), supporting <strong>${escapeHtmlClient(target.assignedPropertyName)}</strong>, with an official Hiring Date of <strong>${escapeHtmlClient(formatReadableDate(target.startDate))}</strong>.${
                  target.agreementEndDate
                    ? ` The current employment / contract term is scheduled through <strong>${escapeHtmlClient(formatReadableDate(target.agreementEndDate))}</strong>.`
                    : ` Their employment status is currently <strong>${escapeHtmlClient(empStatus)}</strong> with no scheduled end date at this time.`
                }`
              : isOffer
              ? `C&amp;SH Group Properties, LLC is pleased to extend this formal Offer of Employment to <strong>${escapeHtmlClient(target.fullLegalName)}</strong> for the position of <strong>${escapeHtmlClient(target.jobTitle)}</strong>, assigned to <strong>${escapeHtmlClient(target.assignedPropertyName)}</strong>, commencing on <strong>${escapeHtmlClient(formatReadableDate(target.startDate))}</strong>. Below are the official terms of your appointment and offered rate of pay.`
              : `Thank you for accepting our Offer of Employment on <strong>${escapeHtmlClient(target.offerAcceptedDate ? formatReadableDate(target.offerAcceptedDate) : '[Offer Acceptance Date]')}</strong>. This official Employment Document confirms your appointment, offered rate of pay, and the date terms of your Current Employment Agreement with C&amp;SH Group Properties, LLC serving as <strong>${escapeHtmlClient(target.jobTitle)}</strong> for <strong>${escapeHtmlClient(target.assignedPropertyName)}</strong>, from <strong>${escapeHtmlClient(formatReadableDate(target.startDate))}</strong> to <strong>${escapeHtmlClient(target.agreementEndDate ? formatReadableDate(target.agreementEndDate) : '[End Date]')}</strong>, at which time a formal review will be conducted to determine offering an extension of services.`
          }
        </p>
      </div>

      <div class="comp-box">
        <div class="comp-banner">
          <div class="comp-title">${isProof ? 'Official Employment Verification Summary' : 'Offered Rate of Pay &amp; Compensation Terms'}</div>
          <div class="comp-rate">${escapeHtmlClient(isProof ? `${target.jobTitle} — ${empStatus}` : payFormatted)}</div>
        </div>
        <div class="comp-grid">
          ${
            isProof
              ? `
                <div class="comp-item"><span class="comp-lbl">Full Legal Name:</span><span class="comp-val">${escapeHtmlClient(target.fullLegalName)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Hiring Date:</span><span class="comp-val">${escapeHtmlClient(formatReadableDate(target.startDate))}</span></div>
                <div class="comp-item"><span class="comp-lbl">Title / Position:</span><span class="comp-val">${escapeHtmlClient(target.jobTitle)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Contract End Date:</span><span class="comp-val">${escapeHtmlClient(endDateLabel)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Employment Status:</span><span class="comp-val">${escapeHtmlClient(empStatus)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Classification:</span><span class="comp-val">${escapeHtmlClient(target.employmentClassification)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Assigned Property:</span><span class="comp-val">${escapeHtmlClient(target.assignedPropertyName)}</span></div>
                ${
                  showProofComp
                    ? `<div class="comp-item"><span class="comp-lbl">Verified Pay Rate:</span><span class="comp-val">${escapeHtmlClient(payFormatted)}</span></div>`
                    : `<div class="comp-item"><span class="comp-lbl">Verification Date:</span><span class="comp-val">${escapeHtmlClient(formatReadableDate(target.documentDate))}</span></div>`
                }
                ${instName ? `<div class="comp-item full"><span class="comp-lbl">Institution:</span><span class="comp-val">${escapeHtmlClient(instName)}</span></div>` : ''}
                ${target.workSchedule ? `<div class="comp-item full"><span class="comp-lbl">Work Schedule:</span><span class="comp-val">${escapeHtmlClient(target.workSchedule)}</span></div>` : ''}
                ${showProofComp && target.paySchedule ? `<div class="comp-item full"><span class="comp-lbl">Pay Schedule:</span><span class="comp-val">${escapeHtmlClient(target.paySchedule)}</span></div>` : ''}
              `
              : `
                <div class="comp-item"><span class="comp-lbl">Full Legal Name:</span><span class="comp-val">${escapeHtmlClient(target.fullLegalName)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Classification:</span><span class="comp-val">${escapeHtmlClient(target.employmentClassification)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Position / Title:</span><span class="comp-val">${escapeHtmlClient(target.jobTitle)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Pay Schedule:</span><span class="comp-val">${escapeHtmlClient(target.paySchedule)}</span></div>
                <div class="comp-item"><span class="comp-lbl">Assigned Property:</span><span class="comp-val">${escapeHtmlClient(target.assignedPropertyName)}</span></div>
                ${
                  isOffer
                    ? `<div class="comp-item"><span class="comp-lbl">Effective Start Date:</span><span class="comp-val">${escapeHtmlClient(formatReadableDate(target.startDate))}</span></div>`
                    : `<div class="comp-item"><span class="comp-lbl">Offer Accepted Date:</span><span class="comp-val">${escapeHtmlClient(target.offerAcceptedDate ? formatReadableDate(target.offerAcceptedDate) : '—')}</span></div>
                       <div class="comp-item full"><span class="comp-lbl">Agreement Term:</span><span class="comp-val">${escapeHtmlClient(formatReadableDate(target.startDate))} &nbsp;to&nbsp; ${escapeHtmlClient(target.agreementEndDate ? formatReadableDate(target.agreementEndDate) : '—')}</span></div>`
                }
                ${target.workSchedule ? `<div class="comp-item full"><span class="comp-lbl">Work Schedule:</span><span class="comp-val">${escapeHtmlClient(target.workSchedule)}</span></div>` : ''}
                ${target.bonusAndBenefits ? `<div class="comp-item full"><span class="comp-lbl">Bonus &amp; Benefits:</span><span class="comp-val">${escapeHtmlClient(target.bonusAndBenefits)}</span></div>` : ''}
              `
          }
        </div>
      </div>

      ${
        dutiesList.length > 0
          ? `<div class="section"><div class="duties-title">${isProof ? 'Short Description of Duties' : 'Core Property Management Responsibilities'}</div>${
              isProof && dutiesList.length === 1
                ? `<p style="font-size: 8.5pt; font-family: Arial, sans-serif; color: #1e293b;">${escapeHtmlClient(dutiesList[0])}</p>`
                : `<ul>${dutiesList.map((d) => `<li>${escapeHtmlClient(d)}</li>`).join('')}</ul>`
            }</div>`
          : ''
      }

      ${
        target.additionalTerms
          ? `<div class="section"><div class="duties-title">${isProof ? 'Additional Verification Notes' : 'Additional Terms &amp; Special Provisions'}</div><p style="font-size: 8.5pt;">${escapeHtmlClient(target.additionalTerms)}</p></div>`
          : ''
      }

      ${
        isProof
          ? target.includeVerificationClosingInProof !== false
            ? `<div class="closing">Should your institution require any further verification or confirmation regarding <strong>${escapeHtmlClient(target.fullLegalName)}</strong>&apos;s employment with C&amp;SH Group Properties, LLC, please contact us directly at <strong>${escapeHtmlClient(target.signatoryPhone || '404-910-3194')}</strong> or <strong>${escapeHtmlClient(target.signatoryEmail || 'candsh@cashgroupproperties.com')}</strong> and reference document <strong>${escapeHtmlClient(target.referenceNumber)}</strong>.</div>`
            : ''
          : `<div class="closing">${
              isOffer && target.expirationDate
                ? `Please review and confirm your acceptance of this offer on or before <strong>${escapeHtmlClient(formatReadableDate(target.expirationDate))}</strong>. `
                : ''
            }This document serves as an official compensation and engagement record issued by C&amp;SH Group Properties, LLC.</div>`
      }
    </div>

    <div class="sig-wrap">
      <table class="sig-table">
        <tr>
          <td>
            <div class="sig-hdr">${isProof ? 'Verified &amp; Authorized By:' : 'Issued &amp; Authorized By:'}</div>
            <div class="sig-line"></div>
            <div><strong>${escapeHtmlClient(target.signatoryName || 'Housing Management')}</strong></div>
            <div>C&amp;SH Group Properties, LLC</div>
            ${target.companyAddress ? `<div style="font-size: 7.5pt; color: #475569;">${escapeHtmlClient(target.companyAddress)}</div>` : ''}
            <div>Date: ${escapeHtmlClient(formatReadableDate(target.documentDate))}</div>
          </td>
          <td>
            ${
              isProof
                ? `<div class="verify-stamp">
                     <div style="font-weight: 800; color: #0b192c; text-transform: uppercase; font-size: 7.4pt; margin-bottom: 3px;">Employer Verification Contact</div>
                     <div><strong>Ref #:</strong> ${escapeHtmlClient(target.referenceNumber)}</div>
                     <div><strong>Direct Phone:</strong> ${escapeHtmlClient(target.signatoryPhone)}</div>
                     <div><strong>Email:</strong> ${escapeHtmlClient(target.signatoryEmail)}</div>
                     <div style="color: #64748b; font-size: 7pt; margin-top: 2px;">Verified On: ${escapeHtmlClient(formatReadableDate(target.documentDate))}</div>
                   </div>`
                : `<div class="sig-hdr">Acknowledged &amp; Accepted By:</div>
                   <div class="sig-line"></div>
                   <div><strong>${escapeHtmlClient(target.fullLegalName)}</strong></div>
                   <div>Full Legal Name &nbsp;|&nbsp; ${escapeHtmlClient(target.jobTitle)}</div>
                   <div>Date: __________________________</div>`
            }
          </td>
        </tr>
      </table>
      <div class="footer">
        C&amp;SH Group Properties, LLC &nbsp;&bull;&nbsp; ${escapeHtmlClient(docHeading)} &nbsp;&bull;&nbsp; Ref: ${escapeHtmlClient(target.referenceNumber)} &nbsp;&bull;&nbsp; ${escapeHtmlClient(target.fullLegalName)}
      </div>
    </div>
  </div>
</body>
</html>`;

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const frameDoc = iframe.contentWindow?.document;
    if (frameDoc) {
      frameDoc.open();
      frameDoc.write(printHtml);
      frameDoc.close();
      setTimeout(() => {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
        setTimeout(() => iframe.remove(), 1500);
      }, 250);
    }
  };

  const openEmailModal = async (docOverride?: PropertyManagerOfferDoc) => {
    let target = docOverride || null;
    if (!target) {
      const saved = await handleSave('issued');
      if (!saved) return;
      target = saved;
    }
    setEmailModalDoc(target);
    setEmailTo(target.managerEmail || '');
    setEmailCc('candsh@cashgroupproperties.com');
    setEmailCustomNote('');
  };

  const handleSendEmail = async () => {
    if (!emailModalDoc) return;
    if (!emailTo.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo.trim())) {
      setFeedback({ type: 'error', text: 'Please enter a valid recipient email address.' });
      return;
    }
    setSendingEmail(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/offer-letters/send-email', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          id: emailModalDoc.id,
          document: emailModalDoc,
          recipientEmail: emailTo.trim(),
          ccEmail: emailCc.trim(),
          customMessage: emailCustomNote.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to email document.');
      }
      if (data.document) {
        setDocuments((prev) => [data.document, ...prev.filter((d) => d.id !== data.document.id)]);
      }
      setEmailModalDoc(null);
      setFeedback({ type: 'success', text: data.message || 'Offer Letter PDF emailed successfully.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to send email.' });
    } finally {
      setSendingEmail(false);
    }
  };

  const handleDeleteDocument = async (id: string) => {
    setDeletingId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/offer-letters/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to delete document.');
      }
      setDocuments((prev) => prev.filter((d) => d.id !== id));
      if (editingId === id) resetForm();
      setFeedback({ type: 'success', text: 'Document deleted from archive.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Unable to delete document.' });
    } finally {
      setDeletingId(null);
    }
  };

  const filteredDocuments = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (d) =>
        d.fullLegalName.toLowerCase().includes(q) ||
        d.referenceNumber.toLowerCase().includes(q) ||
        d.jobTitle.toLowerCase().includes(q) ||
        d.assignedPropertyName.toLowerCase().includes(q)
    );
  }, [documents, searchTerm]);

  const previewRateDisplay = formatOfferedPayRate(
    parseFloat(String(payRateInput).replace(/[^0-9.]/g, '')) || 0,
    payRateUnit
  );

  const previewDuties = useMemo(
    () =>
      dutiesText
        .split(/\r?\n/)
        .map((l) => l.replace(/^[•\-*\s]+/, '').trim())
        .filter(Boolean),
    [dutiesText]
  );

  return (
    <section
      id="admin-offer-letters-section"
      className="bg-white rounded-3xl border border-slate-200 shadow-sm mt-8 overflow-hidden"
    >
      {/* Executive Header */}
      <div className="bg-gradient-to-r from-[#0b192c] via-slate-900 to-indigo-950 text-white px-6 py-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b-2 border-[#c9a86a]">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[#c9a86a]/15 border border-[#c9a86a]/40 flex items-center justify-center shrink-0">
            <Briefcase size={22} className="text-[#e2c285]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-extrabold tracking-tight">
                Offer Letters, Employment &amp; Proof of Employment Documents
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-[#c9a86a]/20 text-[#e2c285] border border-[#c9a86a]/40">
                Official PDF Generator
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-1 max-w-2xl">
              Create, preview, download, print, and email formal Offer Letters, Employment Documents, and institutional &ldquo;To Whom It May Concern&rdquo; Proof of Employment letters for Property Managers and Staff.
            </p>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setSubTab('studio')}
            className={cn(
              'px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-colors cursor-pointer',
              subTab === 'studio'
                ? 'bg-[#c9a86a] text-slate-950 shadow-sm'
                : 'bg-white/10 text-white hover:bg-white/15 border border-white/15'
            )}
          >
            <FileText size={14} /> Document Studio
          </button>
          <button
            type="button"
            onClick={() => setSubTab('directory')}
            className={cn(
              'px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-colors cursor-pointer',
              subTab === 'directory'
                ? 'bg-[#c9a86a] text-slate-950 shadow-sm'
                : 'bg-white/10 text-white hover:bg-white/15 border border-white/15'
            )}
          >
            <ShieldCheck size={14} /> Saved Archive ({documents.length})
          </button>
        </div>
      </div>

      <div className="p-6">
        {/* Feedback Banner */}
        {feedback && (
          <div
            className={cn(
              'mb-5 p-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-3',
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            )}
          >
            <div className="flex items-center gap-2">
              {feedback.type === 'success' ? (
                <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle size={16} className="shrink-0 text-rose-600" />
              )}
              <span>{feedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="p-1 rounded hover:bg-black/5 cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {subTab === 'studio' ? (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* LEFT: Configuration Form */}
            <div className="xl:col-span-6 space-y-5">
              {/* Document Type Selector + Reset */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                    1. Document Type
                  </label>
                  {editingId && (
                    <button
                      type="button"
                      onClick={() => resetForm(documentType)}
                      className="text-[11px] font-bold text-indigo-600 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Plus size={12} /> Start New Document
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleDocumentTypeChange('offer_letter')}
                    className={cn(
                      'p-3 rounded-xl border text-left transition-all cursor-pointer',
                      documentType === 'offer_letter'
                        ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                    )}
                  >
                    <p className="text-xs font-extrabold">Formal Offer Letter</p>
                    <p
                      className={cn(
                        'text-[10px] mt-0.5',
                        documentType === 'offer_letter' ? 'text-slate-300' : 'text-slate-500'
                      )}
                    >
                      Job offer with rate of pay &amp; acceptance signature
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDocumentTypeChange('employment_document')}
                    className={cn(
                      'p-3 rounded-xl border text-left transition-all cursor-pointer',
                      documentType === 'employment_document'
                        ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                    )}
                  >
                    <p className="text-xs font-extrabold">Employment Document</p>
                    <p
                      className={cn(
                        'text-[10px] mt-0.5',
                        documentType === 'employment_document' ? 'text-slate-300' : 'text-slate-500'
                      )}
                    >
                      Accepted offer &amp; agreement term confirmation
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDocumentTypeChange('proof_of_employment')}
                    className={cn(
                      'p-3 rounded-xl border text-left transition-all cursor-pointer',
                      documentType === 'proof_of_employment'
                        ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                    )}
                  >
                    <p className="text-xs font-extrabold">Proof of Employment</p>
                    <p
                      className={cn(
                        'text-[10px] mt-0.5',
                        documentType === 'proof_of_employment' ? 'text-slate-300' : 'text-slate-500'
                      )}
                    >
                      To Whom It May Concern letter for institutions
                    </p>
                  </button>
                </div>

                {/* Editable Document / Offer Number / Name (Unlocked until Finalized) */}
                <div className="mt-3.5 pt-3.5 border-t border-slate-200/80">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="text-[11px] font-extrabold text-slate-700">
                      {documentType === 'offer_letter'
                        ? 'Offer Number / Name'
                        : documentType === 'proof_of_employment'
                        ? 'Verification Number / Reference'
                        : 'Document Number / Name'}
                    </label>
                    {isFinalized ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold">
                        <Lock size={10} /> Finalized — Locked
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                        Draft — Editable
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={referenceNumber}
                      onChange={(e) => {
                        if (!isFinalized) setReferenceNumber(e.target.value);
                      }}
                      disabled={isFinalized}
                      readOnly={isFinalized}
                      maxLength={60}
                      placeholder={
                        documentType === 'offer_letter'
                          ? 'e.g., OFFER-2026-STONEWALL-01 or Senior PM Offer'
                          : documentType === 'proof_of_employment'
                          ? 'e.g., POE-2026-LENDER-01 or Staff Verification'
                          : 'e.g., EMP-2026-PORTFOLIO-01 or Lead PM Agreement'
                      }
                      className={cn(
                        'flex-1 px-3 py-2 rounded-xl border text-xs font-mono font-bold focus:outline-none',
                        isFinalized
                          ? 'bg-slate-100 border-slate-200 text-slate-500 cursor-not-allowed'
                          : 'bg-white border-slate-300 text-slate-900 focus:ring-2 focus:ring-indigo-500'
                      )}
                    />
                    {!isFinalized ? (
                      <button
                        type="button"
                        onClick={() => setReferenceNumber(generateReferenceNumber(documentType))}
                        title="Generate a fresh automatic number"
                        className="px-2.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <RefreshCw size={12} /> Auto
                      </button>
                    ) : (
                      editingId && (
                        <button
                          type="button"
                          onClick={() => openUnlockModal()}
                          title="Unlock finalized document with reason to edit Document Number / Name"
                          className="px-2.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 text-[11px] font-extrabold flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <Unlock size={12} /> Unlock
                        </button>
                      )
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 mt-1">
                    {isFinalized
                      ? 'This document is finalized and locked. Click Unlock (with a reason) if you need to edit the Document Number / Name.'
                      : 'Customize the Reference Number or Name before finalizing. Once finalized & issued, it locks automatically.'}
                  </p>
                  {currentUnlockReasonNote && (
                    <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-amber-50/80 border border-amber-200 text-[10px] text-amber-900">
                      <span className="font-extrabold">Last Unlocked</span>
                      {currentUnlockedAt
                        ? ` (${new Date(currentUnlockedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })})`
                        : ''}
                      : {currentUnlockReasonNote}
                    </div>
                  )}
                </div>
              </div>

              {/* Property Manager / Staff Selection & Full Legal Name */}
              <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-3.5">
                <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                  <UserCheck size={16} className="text-indigo-600" />
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    {documentType === 'proof_of_employment'
                      ? '2. Property Manager / Staff Member & Institution'
                      : '2. Selected Property Manager & Full Legal Name'}
                  </h3>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {documentType === 'proof_of_employment'
                      ? 'Select Registered Property Manager (or type any Staff member below)'
                      : 'Select Registered Property Manager'}
                  </label>
                  <select
                    value={propertyManagerId}
                    onChange={(e) => handleSelectPropertyManager(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">
                      {documentType === 'proof_of_employment'
                        ? '-- Choose a Property Manager (or enter any Staff member manually below) --'
                        : '-- Choose a Property Manager (or enter manually below) --'}
                    </option>
                    {propertyManagers.map((pm) => (
                      <option key={pm.id} value={pm.id}>
                        {pm.name} {pm.email ? `(${pm.email})` : ''} {pm.enabled === false ? '[Inactive]' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-extrabold text-slate-800 mb-1">
                    {documentType === 'proof_of_employment'
                      ? 'Employee / Property Manager / Staff Full Legal Name'
                      : 'Property Manager\'s Full Legal Name'}{' '}
                    <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    value={fullLegalName}
                    onChange={(e) => setFullLegalName(e.target.value)}
                    placeholder="e.g., Cynthia Marie Henderson"
                    maxLength={140}
                    className="w-full px-3.5 py-2.5 rounded-xl border-2 border-indigo-200 focus:border-indigo-500 bg-indigo-50/20 text-sm font-bold text-slate-900 focus:outline-none"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    {documentType === 'proof_of_employment'
                      ? 'Verified Full Legal Name printed on the official "To Whom It May Concern" Proof of Employment letter.'
                      : 'Displayed as the official Full Legal Name in the PDF header, compensation schedule, and acceptance signature block.'}
                  </p>
                </div>

                {documentType === 'proof_of_employment' && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Requesting Institution / Attention (Optional)
                    </label>
                    <input
                      type="text"
                      value={institutionName}
                      onChange={(e) => setInstitutionName(e.target.value)}
                      placeholder="Leave blank for general 'To Whom It May Concern', or e.g., Bank / Mortgage Lender / Leasing Office"
                      maxLength={160}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Email Address</label>
                    <input
                      type="email"
                      value={managerEmail}
                      onChange={(e) => setManagerEmail(e.target.value)}
                      placeholder="manager@example.com"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Phone Number</label>
                    <input
                      type="tel"
                      value={managerPhone}
                      onChange={(e) => setManagerPhone(e.target.value)}
                      placeholder="404-555-0199"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Street Address (Optional)
                    </label>
                    <input
                      type="text"
                      value={streetAddress}
                      onChange={(e) => setStreetAddress(e.target.value)}
                      placeholder="123 Peachtree St NW"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      City, State, ZIP (Optional)
                    </label>
                    <input
                      type="text"
                      value={cityStateZip}
                      onChange={(e) => setCityStateZip(e.target.value)}
                      placeholder="Atlanta, GA 30331"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              </div>

              {/* Offered Rate of Pay & Compensation (Optional toggle for Proof of Employment) */}
              <div className="p-4 rounded-2xl bg-indigo-50/40 border border-indigo-200 space-y-3.5">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-indigo-200/70">
                  <div className="flex items-center gap-2">
                    <DollarSign size={16} className="text-indigo-700" />
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-indigo-900">
                      {documentType === 'proof_of_employment'
                        ? '3. Compensation Verification (Optional)'
                        : '3. Offered Rate of Pay & Compensation'}
                    </h3>
                  </div>
                  {documentType === 'proof_of_employment' && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-indigo-900 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeCompensationInProof}
                        onChange={(e) => setIncludeCompensationInProof(e.target.checked)}
                        className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      Include Pay Rate
                    </label>
                  )}
                </div>

                {documentType === 'proof_of_employment' && !includeCompensationInProof ? (
                  <p className="text-[11px] text-indigo-900/80 leading-relaxed">
                    Rate of Pay is omitted by default for institutional Proof of Employment letters (showing Name, Title, Short Description of Duties, Hiring Date, and End Date if applicable). Check <strong>Include Pay Rate</strong> above if the institution requests income verification.
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-extrabold text-indigo-950 mb-1">
                          {documentType === 'proof_of_employment' ? 'Verified Rate of Pay' : 'Rate of Pay Offered'} (
                          {payRateUnit === 'percentage' ? '%' : 'USD $'}){' '}
                          <span className="text-rose-600">*</span>
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={payRateInput}
                          onChange={(e) => setPayRateInput(e.target.value)}
                          placeholder="28.00"
                          className="w-full px-3.5 py-2.5 rounded-xl border-2 border-indigo-300 bg-white text-sm font-black text-indigo-950 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-extrabold text-indigo-950 mb-1">
                          Pay Basis / Rate Unit <span className="text-rose-600">*</span>
                        </label>
                        <select
                          value={payRateUnit}
                          onChange={(e) => setPayRateUnit(e.target.value as PayRateUnit)}
                          className="w-full px-3 py-2.5 rounded-xl border border-indigo-300 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          <option value="hourly">Hourly ($ / hour)</option>
                          <option value="weekly">Weekly ($ / week)</option>
                          <option value="biweekly">Bi-Weekly ($ / 2 weeks)</option>
                          <option value="monthly">Monthly ($ / month)</option>
                          <option value="annual">Annual Salary ($ / year)</option>
                          <option value="per_booking">Per Managed Booking ($ / booking)</option>
                          <option value="percentage">Revenue Share (% of gross rental)</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">Pay Schedule</label>
                        <select
                          value={paySchedule}
                          onChange={(e) => setPaySchedule(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {PAY_SCHEDULE_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>
                      {documentType !== 'proof_of_employment' && (
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Bonus / Benefits / Stipends (Optional)
                          </label>
                          <input
                            type="text"
                            value={bonusAndBenefits}
                            onChange={(e) => setBonusAndBenefits(e.target.value)}
                            placeholder="e.g., Mileage reimbursement + 5-star review bonus"
                            maxLength={240}
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Position, Assignment & Dates */}
              <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-3.5">
                <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                  <Building2 size={16} className="text-slate-700" />
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    {documentType === 'proof_of_employment'
                      ? '4. Title, Hiring Dates & Short Description of Duties'
                      : '4. Position Details, Property & Dates'}
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Title / Position <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="text"
                      value={jobTitle}
                      onChange={(e) => setJobTitle(e.target.value)}
                      placeholder="e.g., Property Manager, Operations Staff, Maintenance Coordinator"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Employment Classification
                    </label>
                    <select
                      value={employmentClassification}
                      onChange={(e) => setEmploymentClassification(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {CLASSIFICATION_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {documentType === 'proof_of_employment' && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Current Employment Status
                    </label>
                    <select
                      value={employmentStatus}
                      onChange={(e) => setEmploymentStatus(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {EMPLOYMENT_STATUS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Assigned Property</label>
                    <select
                      value={assignedPropertyName}
                      onChange={(e) => setAssignedPropertyName(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {propertyOptions.map((pName) => (
                        <option key={pName} value={pName}>
                          {pName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Work Schedule</label>
                    <input
                      type="text"
                      value={workSchedule}
                      onChange={(e) => setWorkSchedule(e.target.value)}
                      placeholder="Full-Time · Flexible Coverage"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {documentType === 'offer_letter' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Start / Effective Date</label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Document Date</label>
                      <input
                        type="date"
                        value={documentDate}
                        onChange={(e) => setDocumentDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Offer Expires On</label>
                      <input
                        type="date"
                        value={expirationDate}
                        onChange={(e) => setExpirationDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                ) : documentType === 'proof_of_employment' ? (
                  <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200/90 space-y-3">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-900">
                      Hiring Date &amp; Employment / Contract End Date
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Hiring Date <span className="text-rose-600">*</span>
                        </label>
                        <input
                          type="date"
                          value={startDate}
                          onChange={(e) => setStartDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-emerald-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-[11px] font-bold text-slate-700">
                            End Date (Optional)
                          </label>
                          {agreementEndDate && (
                            <button
                              type="button"
                              onClick={() => setAgreementEndDate('')}
                              className="text-[10px] font-bold text-slate-500 hover:text-rose-600 cursor-pointer"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                        <input
                          type="date"
                          value={agreementEndDate}
                          onChange={(e) => setAgreementEndDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">Letter Issue Date</label>
                        <input
                          type="date"
                          value={documentDate}
                          onChange={(e) => setDocumentDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                    </div>
                    <p className="text-[10px] text-emerald-800/90">
                      Leave <strong>End Date</strong> blank if employment is ongoing with no scheduled end date (displays as &ldquo;Ongoing / Active&rdquo;).
                    </p>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-indigo-50/50 border border-indigo-200/80 space-y-3">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-900">
                      Offer Acceptance &amp; Current Employment Agreement Term
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Date Offer Was Accepted <span className="text-rose-600">*</span>
                        </label>
                        <input
                          type="date"
                          value={offerAcceptedDate}
                          onChange={(e) => setOfferAcceptedDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-indigo-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">Document Date</label>
                        <input
                          type="date"
                          value={documentDate}
                          onChange={(e) => setDocumentDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Agreement Start Date <span className="text-rose-600">*</span>
                        </label>
                        <input
                          type="date"
                          value={startDate}
                          onChange={(e) => setStartDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-indigo-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Agreement End Date <span className="text-rose-600">*</span>
                        </label>
                        <input
                          type="date"
                          value={agreementEndDate}
                          onChange={(e) => setAgreementEndDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-indigo-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {documentType === 'proof_of_employment'
                      ? 'Short Description of Duties (Paragraph or one duty per line)'
                      : 'Core Responsibilities (One per line)'}
                  </label>
                  <textarea
                    rows={4}
                    value={dutiesText}
                    onChange={(e) => setDutiesText(e.target.value)}
                    placeholder={
                      documentType === 'proof_of_employment'
                        ? 'Briefly describe the Property Manager or Staff member\'s primary responsibilities...'
                        : undefined
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {documentType === 'proof_of_employment'
                      ? 'Additional Verification Notes (Optional)'
                      : 'Additional Terms / Special Provisions (Optional)'}
                  </label>
                  <textarea
                    rows={2}
                    value={additionalTerms}
                    onChange={(e) => setAdditionalTerms(e.target.value)}
                    placeholder={
                      documentType === 'proof_of_employment'
                        ? 'e.g., Employee is in good standing and eligible for continued service...'
                        : 'e.g., 90-day introductory review period, confidentiality & non-disclosure...'
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {documentType === 'proof_of_employment' && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeVerificationClosingInProof}
                        onChange={(e) => setIncludeVerificationClosingInProof(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0 cursor-pointer"
                      />
                      <span className="text-[11px] leading-relaxed text-slate-700">
                        <strong className="text-slate-900 block mb-0.5">
                          Include Institutional Follow-Up Verification Closing Line (Optional)
                        </strong>
                        &ldquo;Should your institution require any further verification or confirmation regarding{' '}
                        <strong>{fullLegalName.trim() || '[Employee Name]'}</strong>&apos;s employment with C&amp;SH
                        Group Properties, LLC, please contact us directly at{' '}
                        <strong>{formatPhoneDisplay(signatoryPhone, '404-910-3194')}</strong> or{' '}
                        <strong>{signatoryEmail.trim() || 'candsh@cashgroupproperties.com'}</strong> and reference
                        document <strong>{referenceNumber.trim() || '[Verification Number / Reference]'}</strong>.&rdquo;
                      </span>
                    </label>
                  </div>
                )}

                {/* Issuing Signatory & Company Address */}
                <div className="pt-2 border-t border-slate-100 space-y-3">
                  <div>
                    <label className="flex items-center gap-1 text-[11px] font-bold text-slate-600 mb-1">
                      <MapPin size={12} className="text-indigo-600" /> Company Address (Printed on Letterhead)
                    </label>
                    <input
                      type="text"
                      value={companyAddress}
                      onChange={(e) => setCompanyAddress(e.target.value)}
                      placeholder="2844 Stonewall Tell Rd, Atlanta, GA 30331"
                      maxLength={200}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Authorized Signatory</label>
                      <input
                        type="text"
                        value={signatoryName}
                        onChange={(e) => setSignatoryName(e.target.value)}
                        placeholder="First Last"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Company Phone</label>
                      <input
                        type="text"
                        value={signatoryPhone}
                        onChange={(e) => setSignatoryPhone(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Company Email</label>
                      <input
                        type="email"
                        value={signatoryEmail}
                        onChange={(e) => setSignatoryEmail(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* RIGHT: Live Official Letterhead Preview & Actions */}
            <div className="xl:col-span-6 space-y-4">
              {/* Action Toolbar */}
              <div className="p-3.5 rounded-2xl bg-slate-100 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {!isFinalized && (
                    <button
                      type="button"
                      onClick={() => handleSave('draft')}
                      disabled={saving}
                      className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                      Save Draft
                    </button>
                  )}
                  {isFinalized && editingId && (
                    <button
                      type="button"
                      onClick={() => openUnlockModal()}
                      disabled={saving}
                      className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Unlock size={13} />
                      Unlock to Edit
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSave('issued')}
                    disabled={saving}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 size={13} />
                    {isFinalized ? 'Save Finalized Changes' : 'Finalize & Issue'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf()}
                    disabled={downloadingPdf}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    {downloadingPdf ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    Download PDF
                  </button>
                  <button
                    type="button"
                    onClick={handlePrintPreview}
                    className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer size={13} /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() => openEmailModal()}
                    disabled={saving}
                    className="px-3 py-2 rounded-xl bg-[#0b192c] hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Mail size={13} className="text-[#e2c285]" /> Email PDF
                  </button>
                </div>
              </div>

              {/* Live Document Preview Sheet */}
              <div className="rounded-2xl border border-slate-300 bg-white shadow-md overflow-hidden">
                {/* Letterhead Banner */}
                <div className="bg-[#0b192c] text-white px-6 py-5 border-b-4 border-[#c9a86a] flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-extrabold tracking-tight">C&amp;SH Group Properties, LLC</h3>
                    {(companyAddress.trim() || resolvedDefaultCompanyAddress) && (
                      <p className="text-[11px] text-slate-200 font-semibold mt-0.5">
                        {companyAddress.trim() || resolvedDefaultCompanyAddress}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      E: {signatoryEmail || 'candsh@cashgroupproperties.com'} &nbsp;|&nbsp; P:{' '}
                      {formatPhoneDisplay(signatoryPhone, '404-910-3194')}
                    </p>
                  </div>
                  <div className="sm:text-right sm:max-w-[46%]">
                    <span className="text-[10px] font-black uppercase tracking-widest text-[#e2c285] block">
                      {getDocumentTypeMeta(documentType).heading}
                    </span>
                    <span className="font-mono text-xs font-bold text-white block mt-0.5 break-words">
                      {referenceNumber.trim() || '—'}
                    </span>
                    <span className="text-[10px] text-slate-300 block">{formatReadableDate(documentDate)}</span>
                  </div>
                </div>

                {/* Letter Body */}
                <div className="p-6 space-y-4 text-xs text-slate-800 leading-relaxed">
                  {/* Legal Name Callout */}
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 border-l-4 border-l-slate-900">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                      {documentType === 'proof_of_employment'
                        ? 'Employee / Staff Verification — Full Legal Name'
                        : 'Property Manager — Full Legal Name'}
                    </span>
                    <p className="text-base font-black text-slate-900 mt-0.5">
                      {fullLegalName.trim() || (
                        <span className="text-slate-400 italic font-normal">
                          {documentType === 'proof_of_employment'
                            ? 'Select a Property Manager or enter Staff Full Legal Name'
                            : 'Select a Property Manager & enter Full Legal Name'}
                        </span>
                      )}
                    </p>
                    {documentType === 'proof_of_employment' ? (
                      <p className="text-[11px] text-slate-600 mt-1">
                        {[
                          institutionName.trim()
                            ? `Prepared For: ${institutionName.trim()}`
                            : 'Prepared For: To Whom It May Concern (Requesting Institution)',
                          jobTitle ? `Title: ${jobTitle}` : '',
                          managerEmail,
                          managerPhone,
                        ]
                          .filter(Boolean)
                          .join('  •  ')}
                      </p>
                    ) : (
                      (streetAddress || cityStateZip || managerEmail || managerPhone) && (
                        <p className="text-[11px] text-slate-600 mt-1">
                          {[streetAddress, cityStateZip, managerEmail, managerPhone].filter(Boolean).join('  •  ')}
                        </p>
                      )
                    )}
                  </div>

                  {/* Opening Paragraph */}
                  <p className="font-serif text-[13px] text-slate-800">
                    {documentType === 'proof_of_employment' ? (
                      <strong>To Whom It May Concern,</strong>
                    ) : (
                      <>
                        Dear <strong>{fullLegalName.trim() || '[Full Legal Name]'}</strong>,
                      </>
                    )}
                  </p>
                  <p className="font-serif text-[13px] text-slate-700">
                    {documentType === 'proof_of_employment' ? (
                      <>
                        This letter serves as official Proof of Employment for{' '}
                        <strong>{fullLegalName.trim() || '[Full Legal Name]'}</strong> with C&amp;SH Group Properties,
                        LLC.
                        {institutionName.trim() && (
                          <>
                            {' '}
                            This verification is issued at the request of <strong>{institutionName.trim()}</strong>.
                          </>
                        )}{' '}
                        We confirm that <strong>{fullLegalName.trim() || '[Full Legal Name]'}</strong> holds the title
                        of <strong>{jobTitle || 'Property Manager'}</strong> ({employmentClassification}), supporting{' '}
                        <strong>{assignedPropertyName}</strong>, with an official Hiring Date of{' '}
                        <strong>{formatReadableDate(startDate)}</strong>.
                        {agreementEndDate ? (
                          <>
                            {' '}
                            The current employment / contract term is scheduled through{' '}
                            <strong>{formatReadableDate(agreementEndDate)}</strong>.
                          </>
                        ) : (
                          <>
                            {' '}
                            Their employment status is currently <strong>{employmentStatus}</strong> with no scheduled
                            end date at this time.
                          </>
                        )}
                      </>
                    ) : documentType === 'offer_letter' ? (
                      <>
                        C&amp;SH Group Properties, LLC is pleased to extend this formal Offer of Employment to{' '}
                        <strong>{fullLegalName.trim() || '[Full Legal Name]'}</strong> for the position of{' '}
                        <strong>{jobTitle || 'Property Manager'}</strong>, assigned to{' '}
                        <strong>{assignedPropertyName}</strong>, commencing on{' '}
                        <strong>{formatReadableDate(startDate)}</strong>.
                      </>
                    ) : (
                      <>
                        Thank you for accepting our Offer of Employment on{' '}
                        <strong>
                          {offerAcceptedDate ? formatReadableDate(offerAcceptedDate) : '[Offer Acceptance Date]'}
                        </strong>
                        . This official Employment Document confirms your appointment, offered rate of pay, and the date
                        terms of your Current Employment Agreement with C&amp;SH Group Properties, LLC serving as{' '}
                        <strong>{jobTitle || 'Property Manager'}</strong> for{' '}
                        <strong>{assignedPropertyName}</strong>, from{' '}
                        <strong>{formatReadableDate(startDate)}</strong> to{' '}
                        <strong>
                          {agreementEndDate ? formatReadableDate(agreementEndDate) : '[Agreement End Date]'}
                        </strong>
                        , at which time a formal review will be conducted to determine offering an extension of
                        services.
                      </>
                    )}
                  </p>

                  {/* Highlight Card */}
                  {documentType === 'proof_of_employment' ? (
                    <div className="p-4 rounded-xl bg-indigo-50/80 border border-indigo-200">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-indigo-200/80">
                        <div>
                          <span className="text-[10px] font-black uppercase tracking-wider text-indigo-700 block">
                            Official Employment Verification Summary
                          </span>
                          <span className="text-base font-black text-indigo-950">
                            {jobTitle || 'Property Manager'} — {employmentStatus}
                          </span>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-[10px] font-extrabold text-indigo-800">
                          {employmentClassification}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-1.5 gap-x-4 text-[11px]">
                        <div>
                          <span className="text-slate-500">Full Legal Name:</span>{' '}
                          <strong className="text-slate-900">{fullLegalName.trim() || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Hiring Date:</span>{' '}
                          <strong className="text-slate-900">{formatReadableDate(startDate)}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Title / Position:</span>{' '}
                          <strong className="text-slate-900">{jobTitle || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Employment / Contract End:</span>{' '}
                          <strong className="text-slate-900">
                            {agreementEndDate ? formatReadableDate(agreementEndDate) : 'Ongoing / Active (N/A)'}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Assigned Property:</span>{' '}
                          <strong className="text-slate-900">{assignedPropertyName}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Employment Status:</span>{' '}
                          <strong className="text-slate-900">{employmentStatus}</strong>
                        </div>
                        {includeCompensationInProof && (
                          <>
                            <div>
                              <span className="text-slate-500">Verified Rate of Pay:</span>{' '}
                              <strong className="text-indigo-900">{previewRateDisplay}</strong>
                            </div>
                            <div>
                              <span className="text-slate-500">Pay Schedule:</span>{' '}
                              <strong className="text-slate-900">{paySchedule}</strong>
                            </div>
                          </>
                        )}
                        {institutionName.trim() && (
                          <div className="sm:col-span-2">
                            <span className="text-slate-500">Requesting Institution:</span>{' '}
                            <strong className="text-slate-900">{institutionName.trim()}</strong>
                          </div>
                        )}
                        {workSchedule && (
                          <div className="sm:col-span-2">
                            <span className="text-slate-500">Schedule:</span>{' '}
                            <strong className="text-slate-900">{workSchedule}</strong>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-indigo-50/80 border border-indigo-200">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-indigo-200/80">
                        <div>
                          <span className="text-[10px] font-black uppercase tracking-wider text-indigo-700 block">
                            Offered Rate of Pay
                          </span>
                          <span className="text-lg font-black text-indigo-950">{previewRateDisplay}</span>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-[10px] font-extrabold text-indigo-800">
                          {employmentClassification}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-1.5 gap-x-4 text-[11px]">
                        <div>
                          <span className="text-slate-500">Full Legal Name:</span>{' '}
                          <strong className="text-slate-900">{fullLegalName.trim() || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Pay Schedule:</span>{' '}
                          <strong className="text-slate-900">{paySchedule}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Assigned Property:</span>{' '}
                          <strong className="text-slate-900">{assignedPropertyName}</strong>
                        </div>
                        {documentType === 'offer_letter' ? (
                          <div>
                            <span className="text-slate-500">Start Date:</span>{' '}
                            <strong className="text-slate-900">{formatReadableDate(startDate)}</strong>
                          </div>
                        ) : (
                          <>
                            <div>
                              <span className="text-slate-500">Offer Accepted Date:</span>{' '}
                              <strong className="text-slate-900">
                                {offerAcceptedDate ? formatReadableDate(offerAcceptedDate) : '—'}
                              </strong>
                            </div>
                            <div className="sm:col-span-2">
                              <span className="text-slate-500">Current Employment Agreement Term:</span>{' '}
                              <strong className="text-slate-900">
                                {formatReadableDate(startDate)} to{' '}
                                {agreementEndDate ? formatReadableDate(agreementEndDate) : '—'}
                              </strong>
                            </div>
                          </>
                        )}
                        {workSchedule && (
                          <div className="sm:col-span-2">
                            <span className="text-slate-500">Schedule:</span>{' '}
                            <strong className="text-slate-900">{workSchedule}</strong>
                          </div>
                        )}
                        {bonusAndBenefits && (
                          <div className="sm:col-span-2">
                            <span className="text-slate-500">Bonus &amp; Benefits:</span>{' '}
                            <strong className="text-slate-900">{bonusAndBenefits}</strong>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Responsibilities / Short Description of Duties */}
                  {previewDuties.length > 0 && (
                    <div>
                      <p className="font-extrabold text-[11px] uppercase tracking-wider text-slate-600 mb-1.5">
                        {documentType === 'proof_of_employment'
                          ? 'Short Description of Duties'
                          : 'Core Property Management Responsibilities'}
                      </p>
                      {documentType === 'proof_of_employment' && previewDuties.length === 1 ? (
                        <p className="text-[11.5px] text-slate-700 leading-relaxed">{previewDuties[0]}</p>
                      ) : (
                        <ul className="list-disc pl-5 space-y-1 text-[11.5px] text-slate-700">
                          {previewDuties.map((d, idx) => (
                            <li key={idx}>{d}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {/* Additional Terms / Verification Notes */}
                  {additionalTerms.trim() && (
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
                      <strong className="text-slate-900 block mb-0.5">
                        {documentType === 'proof_of_employment'
                          ? 'Additional Verification Notes:'
                          : 'Additional Terms & Provisions:'}
                      </strong>
                      {additionalTerms}
                    </div>
                  )}

                  {/* Optional Proof of Employment Closing Line */}
                  {documentType === 'proof_of_employment' && includeVerificationClosingInProof && (
                    <p className="font-serif text-[12px] text-slate-600 leading-relaxed">
                      Should your institution require any further verification or confirmation regarding{' '}
                      <strong>{fullLegalName.trim() || '[Employee Name]'}</strong>&apos;s employment with C&amp;SH Group
                      Properties, LLC, please contact us directly at{' '}
                      <strong>{formatPhoneDisplay(signatoryPhone, '404-910-3194')}</strong> or{' '}
                      <strong>{signatoryEmail.trim() || 'candsh@cashgroupproperties.com'}</strong> and reference
                      document <strong>{referenceNumber.trim() || '[Verification Number / Reference]'}</strong>.
                    </p>
                  )}

                  {/* Signature / Verification Preview */}
                  <div className="pt-4 mt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-6 text-[11px]">
                    <div>
                      <p className="font-bold text-slate-500 uppercase text-[10px]">
                        {documentType === 'proof_of_employment' ? 'Verified & Authorized By' : 'Issued & Authorized By'}
                      </p>
                      <div className="h-8 border-b border-slate-400 my-1.5" />
                      <p className="font-extrabold text-slate-900">
                        {extractFirstLastName(signatoryName) || signatoryName || 'Housing Management'}
                      </p>
                      <p className="text-slate-600">C&amp;SH Group Properties, LLC</p>
                      {(companyAddress.trim() || resolvedDefaultCompanyAddress) && (
                        <p className="text-[10px] text-slate-500">
                          {companyAddress.trim() || resolvedDefaultCompanyAddress}
                        </p>
                      )}
                      <p className="text-slate-500">Date: {formatReadableDate(documentDate)}</p>
                    </div>
                    {documentType === 'proof_of_employment' ? (
                      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 border-l-4 border-l-[#c9a86a] self-end">
                        <p className="font-extrabold text-[#0b192c] uppercase text-[10px] mb-1">
                          Employer Verification Contact
                        </p>
                        <p className="text-slate-700 font-semibold">Ref #: {referenceNumber.trim() || '—'}</p>
                        <p className="text-slate-600">Phone: {formatPhoneDisplay(signatoryPhone, '404-910-3194')}</p>
                        <p className="text-slate-600 truncate">
                          Email: {signatoryEmail || 'candsh@cashgroupproperties.com'}
                        </p>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          Verified On: {formatReadableDate(documentDate)}
                        </p>
                      </div>
                    ) : (
                      <div>
                        <p className="font-bold text-slate-500 uppercase text-[10px]">Acknowledged &amp; Accepted By</p>
                        <div className="h-8 border-b border-slate-400 my-1.5" />
                        <p className="font-extrabold text-slate-900">
                          {fullLegalName.trim() || '[Full Legal Name]'}
                        </p>
                        <p className="text-slate-600">{jobTitle || 'Property Manager'}</p>
                        <p className="text-slate-500">
                          {documentType === 'offer_letter' && expirationDate
                            ? `Respond by: ${formatReadableDate(expirationDate)}`
                            : 'Date: ________________'}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* SAVED DOCUMENTS ARCHIVE */
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search by Property Manager legal name, reference #, or property..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={loadDocuments}
                  disabled={loadingDocs}
                  className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={13} className={cn(loadingDocs && 'animate-spin')} /> Refresh
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetForm('offer_letter');
                    setSubTab('studio');
                  }}
                  className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus size={14} /> New Offer / Employment Doc
                </button>
              </div>
            </div>

            {loadingDocs ? (
              <div className="py-12 text-center text-slate-400 flex flex-col items-center gap-2">
                <Loader2 size={22} className="animate-spin text-indigo-500" />
                <span className="text-xs font-semibold">Loading Offer Letters &amp; Employment Documents...</span>
              </div>
            ) : filteredDocuments.length === 0 ? (
              <div className="py-12 text-center border-2 border-dashed border-slate-200 rounded-2xl">
                <Briefcase size={28} className="mx-auto text-slate-300 mb-2" />
                <p className="text-sm font-bold text-slate-600">No Offer Letters or Employment Documents saved yet.</p>
                <p className="text-xs text-slate-400 mt-1">
                  Use the Document Studio tab to generate an official PDF with a Property Manager&apos;s full legal name and rate of pay.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredDocuments.map((doc) => (
                  <div
                    key={doc.id}
                    className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 hover:border-indigo-200 transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded">
                          {doc.referenceNumber}
                        </span>
                        <span
                          className={cn(
                            'text-[10px] font-black uppercase px-2 py-0.5 rounded-full',
                            doc.documentType === 'proof_of_employment'
                              ? 'bg-emerald-800 text-white'
                              : 'bg-slate-900 text-white'
                          )}
                        >
                          {getDocumentTypeMeta(doc.documentType).label}
                        </span>
                        <span
                          className={cn(
                            'text-[10px] font-black uppercase px-2 py-0.5 rounded-full',
                            doc.status === 'issued'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          )}
                        >
                          {doc.status === 'issued' ? 'Issued' : 'Draft'}
                        </span>
                      </div>
                      <h4 className="text-sm font-extrabold text-slate-900">
                        {doc.fullLegalName}{' '}
                        <span className="text-xs font-semibold text-slate-500">— {doc.jobTitle}</span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
                        {doc.documentType === 'proof_of_employment' ? (
                          <>
                            <span className="font-extrabold text-emerald-800">
                              Hired: {formatReadableDate(doc.startDate)}
                            </span>
                            <span>
                              End: {doc.agreementEndDate ? formatReadableDate(doc.agreementEndDate) : 'Ongoing'}
                            </span>
                            {doc.includeCompensationInProof && doc.payRateAmount > 0 && (
                              <span className="font-bold text-indigo-900">
                                Rate: {formatOfferedPayRate(doc.payRateAmount, doc.payRateUnit)}
                              </span>
                            )}
                            {doc.institutionName && <span>Institution: {doc.institutionName}</span>}
                          </>
                        ) : (
                          <>
                            <span className="font-extrabold text-indigo-900">
                              Rate of Pay: {formatOfferedPayRate(doc.payRateAmount, doc.payRateUnit)}
                            </span>
                            <span>Property: {doc.assignedPropertyName}</span>
                            <span>Start: {formatReadableDate(doc.startDate)}</span>
                          </>
                        )}
                        {doc.lastEmailedAt && (
                          <span className="text-emerald-700 font-semibold">
                            Emailed to {doc.lastEmailedTo} on{' '}
                            {new Date(doc.lastEmailedAt).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                        )}
                        {doc.lastUnlockedReason && (
                          <span className="text-amber-700 font-semibold">
                            Unlocked: &ldquo;{doc.lastUnlockedReason}&rdquo;
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {doc.status === 'issued' && (
                        <button
                          type="button"
                          onClick={() => openUnlockModal(doc)}
                          className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 text-xs font-extrabold flex items-center gap-1 cursor-pointer"
                          title="Unlock finalized document with reason"
                        >
                          <Unlock size={12} /> Unlock
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => loadIntoForm(doc)}
                        className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 size={12} /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadPdf(doc)}
                        disabled={downloadingPdf}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Download size={12} /> PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => openEmailModal(doc)}
                        className="px-3 py-1.5 rounded-lg bg-[#0b192c] hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Mail size={12} className="text-[#e2c285]" /> Email
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteDocument(doc.id)}
                        disabled={deletingId === doc.id}
                        className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 cursor-pointer"
                        title="Delete document"
                      >
                        {deletingId === doc.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Trash2 size={13} />
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Email PDF Modal */}
      {emailModalDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="bg-[#0b192c] text-white px-6 py-4 flex items-center justify-between border-b-2 border-[#c9a86a]">
              <div>
                <h3 className="text-base font-extrabold">
                  Email {getDocumentTypeMeta(emailModalDoc.documentType).label} PDF
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {emailModalDoc.fullLegalName} &bull;{' '}
                  {emailModalDoc.documentType === 'proof_of_employment'
                    ? `${emailModalDoc.jobTitle} (Hired ${formatReadableDate(emailModalDoc.startDate)})`
                    : formatOfferedPayRate(emailModalDoc.payRateAmount, emailModalDoc.payRateUnit)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEmailModalDoc(null)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {emailModalDoc.documentType === 'proof_of_employment'
                    ? 'Recipient Email (Institution or Employee / Staff)'
                    : 'Recipient Email (Property Manager)'}{' '}
                  <span className="text-rose-600">*</span>
                </label>
                <input
                  type="email"
                  value={emailTo}
                  onChange={(e) => setEmailTo(e.target.value)}
                  placeholder={
                    emailModalDoc.documentType === 'proof_of_employment'
                      ? 'verifications@institution.com or staff@example.com'
                      : 'manager@example.com'
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">CC (Optional)</label>
                <input
                  type="email"
                  value={emailCc}
                  onChange={(e) => setEmailCc(e.target.value)}
                  placeholder="candsh@cashgroupproperties.com"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Personal Note in Email Body (Optional)
                </label>
                <textarea
                  rows={3}
                  value={emailCustomNote}
                  onChange={(e) => setEmailCustomNote(e.target.value)}
                  placeholder={
                    emailModalDoc.documentType === 'proof_of_employment'
                      ? 'Attached is the requested official Proof of Employment letter...'
                      : 'Please review the attached official PDF and reply with any questions...'
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-900 flex items-center gap-2">
                <Calendar size={14} className="shrink-0 text-indigo-600" />
                {emailModalDoc.documentType === 'proof_of_employment' ? (
                  <span>
                    The official 1-page Proof of Employment PDF verifies <strong>{emailModalDoc.fullLegalName}</strong> (
                    <strong>{emailModalDoc.jobTitle}</strong>), Hiring Date{' '}
                    <strong>{formatReadableDate(emailModalDoc.startDate)}</strong>
                    {emailModalDoc.agreementEndDate
                      ? `, End Date ${formatReadableDate(emailModalDoc.agreementEndDate)}`
                      : ' (Ongoing / Active)'}
                    .
                  </span>
                ) : (
                  <span>
                    The official PDF attachment includes <strong>{emailModalDoc.fullLegalName}</strong> and the offered
                    rate of pay (<strong>{formatOfferedPayRate(emailModalDoc.payRateAmount, emailModalDoc.payRateUnit)}</strong>).
                  </span>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEmailModalDoc(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSendEmail}
                  disabled={sendingEmail}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {sendingEmail ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                  {sendingEmail ? 'Sending PDF...' : 'Send Email with PDF'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Unlock Finalized Document Modal (Requires Audit Reason) */}
      {unlockModalDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-amber-200 shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="bg-amber-700 text-white px-6 py-4 flex items-center justify-between border-b-2 border-amber-400">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center">
                  <Unlock size={18} />
                </div>
                <div>
                  <h3 className="text-base font-extrabold">
                    Unlock Finalized {getDocumentTypeMeta(unlockModalDoc.documentType).label}
                  </h3>
                  <p className="text-[11px] text-amber-100 mt-0.5">
                    {unlockModalDoc.referenceNumber} &bull; {unlockModalDoc.fullLegalName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setUnlockModalDoc(null)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-amber-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Unlocking returns this finalized document to <strong>Draft</strong> status so you can edit the{' '}
                <strong>Offer Number / Name</strong> and any other terms before re-finalizing. Your reason is recorded
                in the internal Admin audit history (never shown on the PDF).
              </p>

              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5">
                  Quick Reasons
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    'Need to change date in Offer Number',
                    'Update Offer Number / Name',
                    'Correct Property Manager legal name or dates',
                    'Adjust offered rate of pay or terms',
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setUnlockReason(preset);
                        setUnlockError(null);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-[11px] font-bold transition-colors cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Reason for Unlocking <span className="text-rose-600">*</span>
                </label>
                <textarea
                  rows={3}
                  value={unlockReason}
                  onChange={(e) => {
                    setUnlockReason(e.target.value);
                    if (unlockError) setUnlockError(null);
                  }}
                  maxLength={500}
                  placeholder="e.g., Need to change date in offer number before resending to Property Manager..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
                {unlockError && (
                  <p className="text-[11px] font-semibold text-rose-600 mt-1 flex items-center gap-1">
                    <AlertCircle size={12} /> {unlockError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setUnlockModalDoc(null)}
                  disabled={unlocking}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUnlock}
                  disabled={unlocking}
                  className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {unlocking ? <Loader2 size={14} className="animate-spin" /> : <Unlock size={14} />}
                  {unlocking ? 'Unlocking...' : 'Confirm Unlock to Draft'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
