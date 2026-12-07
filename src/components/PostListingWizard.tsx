import L from 'leaflet';
import React, { useEffect, useRef, useState } from 'react';
import {
  CITIES_DATA,
  PG_PHOTOS,
  SAMPLE_FLAT_ONLY_GALLERY,
  SAMPLE_PG_ONLY_GALLERY,
} from '../data/seedData';
import type { GenderPref, Language, Listing, ListingType, UserProfile } from '../types/sahiroomie';
import { formatINR } from '../utils/compatibility';
import { normalizeIndianWhatsAppDigits } from '../utils/contactLinks';
import { resizeImageFileToDataUrl } from '../utils/imageResize';
import { MAP_TILE_ATTRIBUTIONS, MAP_TILE_URLS } from '../utils/mapClustering';
import { Icon } from './Icon';

const BENGALURU_AREA_COORDS: Record<string, { lat: number; lng: number }> = {
  Koramangala: { lat: 12.9352, lng: 77.6245 },
  Indiranagar: { lat: 12.9784, lng: 77.6408 },
  'HSR Sector 2': { lat: 12.9121, lng: 77.6446 },
  Whitefield: { lat: 12.9718, lng: 77.7346 },
  Bellandur: { lat: 12.9279, lng: 77.6762 },
  'BTM Layout': { lat: 12.9166, lng: 77.6101 },
  Marathahalli: { lat: 12.9569, lng: 77.7011 },
  'Electronic City': { lat: 12.8452, lng: 77.6602 },
  Jayanagar: { lat: 12.925, lng: 77.5838 },
  Hebbal: { lat: 13.0458, lng: 77.6203 },
  Madiwala: { lat: 12.9226, lng: 77.6174 },
  Bommanahalli: { lat: 12.903, lng: 77.6245 },
  'KR Puram': { lat: 13.017, lng: 77.7044 },
  Yelahanka: { lat: 13.1007, lng: 77.5963 },
};

interface PostListingWizardProps {
  onClose: () => void;
  onPublish: (listing: Listing) => Promise<{ ok: boolean; error?: string } | void> | void;
  userProfile: UserProfile;
  lang: Language;
  darkMode: boolean;
}

export const PostListingWizard: React.FC<PostListingWizardProps> = ({
  onClose,
  onPublish,
  userProfile,
  darkMode,
}) => {
  const initialCityMeta = CITIES_DATA.find((c) => c.id === userProfile.city) || CITIES_DATA[0];
  const [step, setStep] = useState(1);
  const [type, setType] = useState<ListingType>('Room in a flat');
  const [city, setCity] = useState(initialCityMeta.id);
  const [area, setArea] = useState(initialCityMeta.landmarks[0]);
  const [areaTouched, setAreaTouched] = useState(false);
  const [pinPos, setPinPos] = useState({ x: 34, y: 34 });
  const [latLng, setLatLng] = useState({ lat: initialCityMeta.lat, lng: initialCityMeta.lng });
  const wizardMapRef = useRef<HTMLDivElement | null>(null);
  const [rent, setRent] = useState('6500');
  const [deposit, setDeposit] = useState('15000');
  const [availableFrom, setAvailableFrom] = useState('2026-11-20');
  const [urgentDays, setUrgentDays] = useState(3);
  const [sizeSqFt, setSizeSqFt] = useState('135');
  const [furnishing, setFurnishing] = useState('Semi-Furnished');
  const [attachedBath, setAttachedBath] = useState(true);
  const [balcony, setBalcony] = useState(false);
  const [parking, setParking] = useState('2-Wheeler');
  const [photos, setPhotos] = useState<string[]>([
    PG_PHOTOS.budgetSingleRoom,
    PG_PHOTOS.washroomBommanahalliSingle,
    PG_PHOTOS.flatBudgetKitchenSlab,
  ]);
  const [photosCustomized, setPhotosCustomized] = useState(false);
  const [photoUploadBusy, setPhotoUploadBusy] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [wizardError, setWizardError] = useState('');
  const [prefGender, setPrefGender] = useState<GenderPref>('Any');
  const [smoking, setSmoking] = useState('No smoking');
  const [drinking, setDrinking] = useState('Occasional');
  const [pets, setPets] = useState('No pets');
  const [diet, setDiet] = useState('Veg / Egg');
  const [hygieneVerified, setHygieneVerified] = useState(true);
  const [title, setTitle] = useState(`Budget ${type} — ${area}, ${city}`);
  const [titleTouched, setTitleTouched] = useState(false);
  const [description, setDescription] = useState(
    'Clean everyday room with cot, cupboard, ceiling fan, Wi-Fi, and direct owner/flatmate deal with zero brokerage.'
  );
  const [houseRules, setHouseRules] = useState(
    'Keep common kitchen clean. No loud parties on weekdays.'
  );
  const [hostPhone, setHostPhone] = useState(userProfile.phone || '');
  const [hostEmail, setHostEmail] = useState(userProfile.email || '');
  const [sourceTag, setSourceTag] = useState('Direct Owner');

  const totalSteps = 8;
  const mapInstanceRef = useRef<L.Map | null>(null);
  const mapCircleRef = useRef<L.Circle | null>(null);
  const mapPinRef = useRef<L.CircleMarker | null>(null);

  const handleCityChange = (newCity: string) => {
    setCity(newCity);
    const meta = CITIES_DATA.find((c) => c.id === newCity);
    if (meta) {
      setLatLng({ lat: meta.lat, lng: meta.lng });
      if (!areaTouched) {
        setArea(meta.landmarks[0]);
      }
    }
  };

  useEffect(() => {
    if (!titleTouched) {
      setTitle(`Bright ${type} — ${area}, ${city}`);
    }
  }, [type, area, city, titleTouched]);

  useEffect(() => {
    if (!photosCustomized) {
      setPhotos(
        type === 'PG'
          ? SAMPLE_PG_ONLY_GALLERY.slice(0, 3)
          : SAMPLE_FLAT_ONLY_GALLERY.slice(0, 3)
      );
    }
  }, [type, photosCustomized]);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 5);
    e.target.value = '';
    if (!files.length) return;
    setWizardError('');
    setPhotoUploadBusy(true);
    try {
      const dataUrls: string[] = [];
      for (const file of files) {
        if (!file.type.startsWith('image/')) continue;
        const resized = await resizeImageFileToDataUrl(file, 720);
        dataUrls.push(resized);
      }
      if (!dataUrls.length) {
        setWizardError('Please select valid JPEG, PNG, or WebP room photographs.');
      } else {
        setPhotosCustomized(true);
        setPhotos((prev) => [...dataUrls, ...prev].slice(0, 8));
      }
    } catch {
      setWizardError('Could not process one of the selected photos. Try a standard JPG or PNG image.');
    } finally {
      setPhotoUploadBusy(false);
    }
  };

  const addSamplePhoto = () => {
    const pool = type === 'PG' ? SAMPLE_PG_ONLY_GALLERY : SAMPLE_FLAT_ONLY_GALLERY;
    const next = pool[photos.length % pool.length];
    setPhotosCustomized(true);
    setPhotos((prev) => [...prev, next].slice(0, 8));
  };

  const selectAreaPreset = (presetArea: string) => {
    setAreaTouched(true);
    setArea(presetArea);
    const presetCoords = city === 'Bengaluru' ? BENGALURU_AREA_COORDS[presetArea] : undefined;
    if (presetCoords) {
      setLatLng(presetCoords);
      const nextLatLng = L.latLng(presetCoords.lat, presetCoords.lng);
      mapCircleRef.current?.setLatLng(nextLatLng);
      mapPinRef.current?.setLatLng(nextLatLng);
      mapInstanceRef.current?.setView(nextLatLng, 14, { animate: true });
    }
  };

  const movePhoto = (idx: number, dir: number) => {
    const target = idx + dir;
    if (target < 0 || target >= photos.length) return;
    const copy = [...photos];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    setPhotos(copy);
  };

  useEffect(() => {
    if (step !== 2 || !wizardMapRef.current) return;
    const cityMeta = CITIES_DATA.find((c) => c.id === city) || CITIES_DATA[0];
    const initialCenter: [number, number] = [cityMeta.lat, cityMeta.lng];
    setLatLng({ lat: cityMeta.lat, lng: cityMeta.lng });

    const map = L.map(wizardMapRef.current, {
      center: initialCenter,
      zoom: 13,
      zoomControl: true,
      attributionControl: true,
    });
    map.attributionControl.setPrefix(false);

    L.tileLayer(MAP_TILE_URLS.street, {
      attribution: MAP_TILE_ATTRIBUTIONS.street,
      maxZoom: 18,
    }).addTo(map);

    const circle = L.circle(initialCenter, {
      color: '#2563EB',
      weight: 2,
      dashArray: '5 4',
      fillColor: '#2563EB',
      fillOpacity: 0.16,
      radius: 1000,
    }).addTo(map);

    const pinDot = L.circleMarker(initialCenter, {
      radius: 6,
      color: '#FFFFFF',
      weight: 2,
      fillColor: '#2563EB',
      fillOpacity: 1,
    }).addTo(map);

    mapInstanceRef.current = map;
    mapCircleRef.current = circle;
    mapPinRef.current = pinDot;

    map.on('click', (e: L.LeafletMouseEvent) => {
      const clicked = { lat: e.latlng.lat, lng: e.latlng.lng };
      setLatLng(clicked);
      circle.setLatLng(e.latlng);
      pinDot.setLatLng(e.latlng);
      map.panTo(e.latlng, { animate: true });
    });

    const timer = window.setTimeout(() => map.invalidateSize({ animate: false }), 180);

    return () => {
      window.clearTimeout(timer);
      mapInstanceRef.current = null;
      mapCircleRef.current = null;
      mapPinRef.current = null;
      map.remove();
    };
  }, [step, city]);

  const handleFinalPublish = async () => {
    if (publishBusy) return;
    setWizardError('');
    setPublishBusy(true);
    const cityMeta = CITIES_DATA.find((c) => c.id === city) || CITIES_DATA[0];
    const hostDisplayName = userProfile.name.trim() || 'Sahiroomie Host';
    const newListing: Listing = {
      id: 'lst-' + Date.now(),
      title: title.trim() || `${type} in ${area}`,
      titleHi: `${area}, ${cityMeta.hi} में ${type}`,
      titleKn: `${cityMeta.kn} (${area}) ನಲ್ಲಿ ${type}`,
      titleMr: `${area}, ${cityMeta.mr} येथे ${type}`,
      type,
      city,
      state: cityMeta.state,
      area,
      landmark: `Near ${area}`,
      rent: Math.max(1500, Number(rent) || 10000),
      deposit: Math.max(0, Number(deposit) || 20000),
      sizeSqFt: Math.max(60, Number(sizeSqFt) || 140),
      gender: prefGender,
      urgentDays: Number(urgentDays),
      countdownSeconds: Number(urgentDays) * 24 * 3600,
      distanceKm: 1.1,
      createdHoursAgo: 0,
      hygieneRating: hygieneVerified ? 4.9 : 4.4,
      hygieneVerified,
      furnishing,
      attachedBath,
      balcony,
      parking,
      moveInDate: availableFrom,
      lat: latLng.lat,
      lng: latLng.lng,
      pinX: pinPos.x,
      pinY: pinPos.y,
      existingRoommate: {
        name: hostDisplayName,
        age: userProfile.age,
        roleTag: 'Verified Sahiroomie Host',
        sleepVibe: 'Flexible',
        socialBattery: 'Ambivert',
        cleanlinessVibe: hygieneVerified ? 'Pinterest Clean' : 'Organized Chaos',
        wfhNoise: 'Quiet WFH',
        vibeTags: ['Splitwise 50-50', 'Earphones After 11 PM'],
        expectations: description,
      },
      nearbyPlaces: [
        { name: `${area} Metro / Transit`, category: 'Transit', dist: '450 m', walk: '5 min walk' },
        { name: `${cityMeta.landmarks[0] || 'Tech Hub'}`, category: 'Work/Study', dist: '1.8 km', walk: '7 min auto' },
        { name: '24x7 Pharmacy & Supermarket', category: 'Essentials', dist: '250 m', walk: '3 min walk' },
      ],
      host: {
        userId: userProfile.userId,
        name: hostDisplayName,
        role: type === 'PG' ? 'Room manager' : 'Host',
        isRoomManager: type === 'PG',
        verified: true,
        responseTime: 'Replies in 5 mins',
        listingsCount: 1,
        avatar: hostDisplayName.slice(0, 2).toUpperCase(),
        phone: hostPhone.trim() || undefined,
        whatsapp: hostPhone.trim() || undefined,
        email: hostEmail.trim() || undefined,
        contactType: type === 'PG' ? 'Official Booking Desk' : 'Direct Owner',
      },
      sourceTag,
      compatibility: {
        smoking,
        drinking,
        pets,
        diet,
        sleep: 'Flexible',
        wfh: 'Hybrid WFH',
        coupleFriendly: false,
      },
      description,
      houseRules,
      photos:
        photos.length >= 3
          ? photos
          : (type === 'PG' ? SAMPLE_PG_ONLY_GALLERY : SAMPLE_FLAT_ONLY_GALLERY).slice(0, 3),
      photoLabels:
        type === 'PG'
          ? ['PG Room View', 'Attached PG Washroom', 'PG Dining & Common Area']
          : ['Room View', 'Attached Washroom', 'Kitchen / Common Area'],
    };
    try {
      const result = await onPublish(newListing);
      if (result && result.ok === false && result.error) {
        setWizardError(result.error);
      }
    } finally {
      setPublishBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col modal-slide-up lg:max-w-2xl lg:mx-auto lg:my-4 lg:rounded-3xl lg:border lg:shadow-2xl overflow-hidden"
      style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
    >
      <div className="px-4 pt-3 pb-2 border-b space-y-2.5" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => (step > 1 ? setStep(step - 1) : onClose())}
            className="w-11 h-11 rounded-full flex items-center justify-center border"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            aria-label={step > 1 ? 'Previous step' : 'Close wizard'}
          >
            <Icon name={step > 1 ? 'chevronLeft' : 'close'} size={18} />
          </button>
          <span className="text-xs font-extrabold tracking-wide">
            Step {step} of {totalSteps}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-bold px-3 py-2"
            style={{ color: 'var(--text-muted)' }}
          >
            Cancel
          </button>
        </div>
        <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
          <div
            className="h-full bg-[#2563EB] transition-all duration-300"
            style={{ width: `${(step / totalSteps) * 100}%` }}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 no-scrollbar">
        {step === 1 && (
          <div className="space-y-3">
            <h2 className="text-xl font-extrabold">What are you listing?</h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Choose the accommodation type so seekers find you faster.
            </p>
            {(
              [
                { id: 'Room in a flat', title: 'Room in a flat', desc: 'Private or shared bedroom in an existing flat' },
                { id: 'PG', title: 'PG Bed', desc: 'Paying Guest accommodation with meals or housekeeping' },
                { id: 'Flat', title: 'Full Flat / Roommate Search', desc: 'Looking for flatmates to rent a 1BHK/2BHK/3BHK together' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setType(opt.id)}
                className={`w-full p-4 rounded-2xl border text-left transition-all ${
                  type === opt.id ? 'border-[#2563EB] ring-2 ring-[#2563EB]/20' : ''
                }`}
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: type === opt.id ? '#2563EB' : 'var(--border)',
                }}
              >
                <div className="font-extrabold text-sm">{opt.title}</div>
                <div className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{opt.desc}</div>
              </button>
            ))}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <h2 className="text-xl font-extrabold">Pin neighborhood location</h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Your exact house number is hidden inside a <strong>1 km privacy circle</strong> until a visit is scheduled.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={city}
                onChange={(e) => handleCityChange(e.target.value)}
                aria-label="City"
                className="h-11 px-3 rounded-2xl border text-xs font-bold outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              >
                {CITIES_DATA.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <input
                type="text"
                value={area}
                aria-label="Area or Sector"
                onChange={(e) => {
                  setAreaTouched(true);
                  setArea(e.target.value);
                }}
                placeholder="Area / Sector"
                className="h-11 px-3 rounded-2xl border text-xs font-bold outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(CITIES_DATA.find((c) => c.id === city)?.landmarks || []).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => selectAreaPreset(loc)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
                    area === loc ? 'bg-[#2563EB] text-white border-[#2563EB] hover:bg-[#1D4ED8]' : ''
                  }`}
                  style={area !== loc ? { backgroundColor: 'var(--surface)', borderColor: 'var(--border)' } : {}}
                >
                  {loc}
                </button>
              ))}
            </div>

            <div className="relative h-60 rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <div ref={wizardMapRef} className="w-full h-full isolate z-0 sahi-street-map" />
              <div className="absolute bottom-2 left-2 z-10 px-2.5 py-1 rounded-full bg-black/75 text-white text-[10px] font-semibold pointer-events-none">
                1 km Privacy Circle · Tap map to move ({latLng.lat.toFixed(4)}, {latLng.lng.toFixed(4)})
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="text-xl font-extrabold">Rent, deposit & urgency</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="wizard-rent" className="text-xs font-bold block mb-1">Monthly Rent (₹)</label>
                <input
                  id="wizard-rent"
                  type="number"
                  value={rent}
                  onChange={(e) => setRent(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-2xl border text-sm font-extrabold outline-none"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
                <span className="text-[11px] font-semibold text-[#2563EB]">{formatINR(rent)}/mo</span>
              </div>
              <div>
                <label htmlFor="wizard-deposit" className="text-xs font-bold block mb-1">Security Deposit (₹)</label>
                <input
                  id="wizard-deposit"
                  type="number"
                  value={deposit}
                  onChange={(e) => setDeposit(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-2xl border text-sm font-extrabold outline-none"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{formatINR(deposit)}</span>
              </div>
            </div>

            <div>
              <label htmlFor="wizard-available" className="text-xs font-bold block mb-1">Available From</label>
              <input
                id="wizard-available"
                type="date"
                value={availableFrom}
                onChange={(e) => setAvailableFrom(e.target.value)}
                className="w-full h-11 px-3.5 rounded-2xl border text-sm font-semibold outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              />
            </div>

            <div>
              <label className="text-xs font-bold block mb-1.5">Need to fill within (Urgency badge)</label>
              <div className="flex flex-wrap gap-2">
                {[1, 3, 6, 15, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setUrgentDays(d)}
                    className={`px-4 py-2 rounded-full text-xs font-bold border transition-colors ${
                      urgentDays === d ? 'bg-[#2563EB] text-white border-[#2563EB] hover:bg-[#1D4ED8]' : ''
                    }`}
                    style={urgentDays !== d ? { backgroundColor: 'var(--surface)', borderColor: 'var(--border)' } : {}}
                  >
                    {d} {d === 1 ? 'day' : 'days'}
                  </button>
                ))}
              </div>
              {urgentDays <= 6 && (
                <p className="text-[11px] font-semibold text-[#059669] mt-1.5">
                  Featured in the Home “Urgent: moving in within 6 days” carousel!
                </p>
              )}
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h2 className="text-xl font-extrabold">Room details & amenities</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold block mb-1">Room Size (sq ft)</label>
                <input
                  type="number"
                  value={sizeSqFt}
                  onChange={(e) => setSizeSqFt(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-2xl border text-sm font-bold outline-none"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
              </div>
              <div>
                <label className="text-xs font-bold block mb-1">Furnishing</label>
                <select
                  value={furnishing}
                  onChange={(e) => setFurnishing(e.target.value)}
                  className="w-full h-11 px-3 rounded-2xl border text-xs font-bold outline-none"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                >
                  <option>Fully Furnished</option>
                  <option>Semi-Furnished</option>
                  <option>Unfurnished</option>
                </select>
              </div>
            </div>

            <div className="space-y-2">
              {[
                { label: 'Attached Washroom', val: attachedBath, set: setAttachedBath },
                { label: 'Private / Shared Balcony', val: balcony, set: setBalcony },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => item.set(!item.val)}
                  className="w-full p-3.5 rounded-2xl border flex items-center justify-between"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <span className="text-xs font-bold">{item.label}</span>
                  <span className={`px-3 py-1 rounded-full text-xs font-extrabold ${item.val ? 'bg-[#059669] text-white' : 'bg-gray-300/40'}`}>
                    {item.val ? 'Yes' : 'No'}
                  </span>
                </button>
              ))}
            </div>

            <div>
              <label className="text-xs font-bold block mb-1.5">Parking</label>
              <div className="flex gap-2">
                {['None', '2-Wheeler', 'Car & Bike'].map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setParking(p)}
                    className={`px-3.5 py-2 rounded-full text-xs font-bold border transition-colors ${
                      parking === p ? 'bg-[#2563EB] text-white border-[#2563EB] hover:bg-[#1D4ED8]' : ''
                    }`}
                    style={parking !== p ? { backgroundColor: 'var(--surface)', borderColor: 'var(--border)' } : {}}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl font-extrabold">Room photos (min 3)</h2>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Upload real photos or add sample interiors. Reorder cover photo.
                </p>
              </div>
              <span className={`text-xs font-bold ${photos.length >= 3 ? 'text-[#059669]' : 'text-[#DC2626]'}`}>
                {photos.length}/3+
              </span>
            </div>

            <div className="flex gap-2">
              <label className="flex-1 h-11 rounded-2xl border border-dashed flex items-center justify-center gap-2 text-xs font-bold cursor-pointer" style={{ borderColor: '#2563EB', color: '#2563EB' }}>
                <Icon name="camera" size={16} /> {photoUploadBusy ? 'Compressing real photos...' : 'Upload Real Photos'}
                <input type="file" accept="image/*" multiple onChange={handlePhotoUpload} className="hidden" disabled={photoUploadBusy} />
              </label>
              <button
                type="button"
                onClick={addSamplePhoto}
                className="px-3.5 h-11 rounded-2xl border text-xs font-bold"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                + Verified Room Photo
              </button>
            </div>

            {photos.length < 3 && (
              <p className="text-xs font-semibold text-[#DC2626]">
                Please include at least 3 room photos to continue.
              </p>
            )}

            <div className="space-y-2">
              {photos.map((src, idx) => (
                <div key={idx} className="p-2 rounded-2xl border flex items-center gap-3" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <img src={src} alt={`Room preview ${idx + 1}`} referrerPolicy="no-referrer" className="w-16 h-12 rounded-xl object-cover shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold">
                      {idx === 0
                        ? 'Cover Photo (Room View)'
                        : idx === 1
                          ? 'Photo #2 (Actual Washroom)'
                          : idx === 2
                            ? type === 'PG'
                              ? 'Photo #3 (PG Dining / Common Area)'
                              : 'Photo #3 (Flat Kitchen / Balcony)'
                            : `Photo #${idx + 1}`}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Upload your own real {type === 'PG' ? 'PG' : 'flat'} photo above
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => movePhoto(idx, -1)}
                      disabled={idx === 0}
                      aria-label={`Move photo ${idx + 1} up`}
                      className="w-8 h-8 text-xs font-bold rounded-lg border disabled:opacity-30"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      onClick={() => movePhoto(idx, 1)}
                      disabled={idx === photos.length - 1}
                      aria-label={`Move photo ${idx + 1} down`}
                      className="w-8 h-8 text-xs font-bold rounded-lg border disabled:opacity-30"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      ↓
                    </button>
                    {photos.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPhotos(photos.filter((_, i) => i !== idx))}
                        className="w-8 h-8 flex items-center justify-center text-[#DC2626]"
                        aria-label={`Remove photo ${idx + 1}`}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {step === 6 && (
          <div className="space-y-4">
            <h2 className="text-xl font-extrabold">Compatibility & hygiene</h2>
            <div>
              <label className="text-xs font-bold block mb-1.5">Preferred Gender</label>
              <div className="flex flex-wrap gap-2">
                {(['Any', 'Male', 'Female', 'Other'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setPrefGender(g)}
                    className={`px-3.5 py-2 rounded-full text-xs font-bold border transition-colors ${prefGender === g ? 'bg-[#2563EB] text-white border-[#2563EB] hover:bg-[#1D4ED8]' : ''}`}
                    style={prefGender !== g ? { backgroundColor: 'var(--surface)', borderColor: 'var(--border)' } : {}}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-xs font-bold block mb-1">Diet</label>
                <select value={diet} onChange={(e) => setDiet(e.target.value)} className="w-full h-11 px-3 rounded-2xl border text-xs font-bold" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  <option>Veg / Egg</option>
                  <option>Pure Veg</option>
                  <option>Veg & Non-Veg</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold block mb-1">Smoking</label>
                <select value={smoking} onChange={(e) => setSmoking(e.target.value)} className="w-full h-11 px-3 rounded-2xl border text-xs font-bold" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  <option>No smoking</option>
                  <option>Balcony only</option>
                  <option>Allowed</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold block mb-1">Drinking</label>
                <select value={drinking} onChange={(e) => setDrinking(e.target.value)} className="w-full h-11 px-3 rounded-2xl border text-xs font-bold" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  <option>Occasional</option>
                  <option>No alcohol</option>
                  <option>Social</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold block mb-1">Pets</label>
                <select value={pets} onChange={(e) => setPets(e.target.value)} className="w-full h-11 px-3 rounded-2xl border text-xs font-bold" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  <option>No pets</option>
                  <option>Pet friendly</option>
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setHygieneVerified(!hygieneVerified)}
              className="w-full p-3.5 rounded-2xl border flex items-center justify-between text-left"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div>
                <div className="text-xs font-bold">Commit to Hygiene Standard</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Regular washroom & common-area cleaning schedule</div>
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-extrabold ${hygieneVerified ? 'bg-[#059669] text-white' : 'bg-gray-300/40'}`}>
                {hygieneVerified ? 'Enabled' : 'Off'}
              </span>
            </button>
          </div>
        )}

        {step === 7 && (
          <div className="space-y-3">
            <h2 className="text-xl font-extrabold">Description, rules & direct contact</h2>
            <div>
              <label htmlFor="wizard-title" className="text-xs font-bold block mb-1">Listing Headline</label>
              <input
                id="wizard-title"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitleTouched(true);
                  setTitle(e.target.value);
                }}
                className="w-full h-11 px-3.5 rounded-2xl border text-xs font-bold outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="wizard-phone" className="text-xs font-bold block mb-1">WhatsApp / Call Number</label>
                <input
                  id="wizard-phone"
                  type="tel"
                  value={hostPhone}
                  onChange={(e) => setHostPhone(e.target.value)}
                  placeholder="+91 98450 12345"
                  className="w-full h-11 px-3.5 rounded-2xl border text-xs font-bold outline-none"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
              </div>
              <div>
                <label htmlFor="wizard-email" className="text-xs font-bold block mb-1">Direct Email (Optional)</label>
                <input
                  id="wizard-email"
                  type="email"
                  value={hostEmail}
                  onChange={(e) => setHostEmail(e.target.value)}
                  placeholder="host@example.com"
                  className="w-full h-11 px-3.5 rounded-2xl border text-xs font-bold outline-none"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-bold block mb-1">Posting Source / Type</label>
              <div className="flex flex-wrap gap-1.5">
                {['Direct Owner', 'Flat & Flatmates', 'OLX Direct', 'NoBroker Style', 'Verified PG'].map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSourceTag(tag)}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-bold border transition-colors ${
                      sourceTag === tag ? 'bg-[#2563EB] text-white border-[#2563EB] hover:bg-[#1D4ED8]' : ''
                    }`}
                    style={sourceTag !== tag ? { backgroundColor: 'var(--surface)', borderColor: 'var(--border)' } : {}}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label htmlFor="wizard-desc" className="text-xs font-bold block mb-1">About the Room & Flatmates</label>
              <textarea
                id="wizard-desc"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full p-3.5 rounded-2xl border text-xs leading-relaxed outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              />
            </div>
            <div>
              <label htmlFor="wizard-rules" className="text-xs font-bold block mb-1">House Rules</label>
              <textarea
                id="wizard-rules"
                rows={2}
                value={houseRules}
                onChange={(e) => setHouseRules(e.target.value)}
                className="w-full p-3.5 rounded-2xl border text-xs leading-relaxed outline-none"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              />
            </div>
          </div>
        )}

        {step === 8 && (
          <div className="space-y-4">
            <h2 className="text-xl font-extrabold">Preview & publish</h2>
            <div className="rounded-2xl border overflow-hidden" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
              <img src={photos[0]} alt="Cover preview" referrerPolicy="no-referrer" className="w-full h-40 object-cover" />
              <div className="p-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#2563EB]">{type} · {prefGender} · {sourceTag}</span>
                  <span className="text-xs font-extrabold text-[#DC2626]">Fills in {urgentDays}d</span>
                </div>
                <div className="font-extrabold text-sm">{title}</div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {area}, {city} · {sizeSqFt} sq ft
                </div>
                <div className="text-[11px] font-semibold text-[#059669]">
                  Contact: {hostPhone || 'In-app chat'}{hostEmail ? ` · ${hostEmail}` : ''}
                </div>
                <div className="text-base font-extrabold pt-1 font-mono-num">
                  {formatINR(rent)}/mo{' '}
                  <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
                    (Deposit {formatINR(deposit)})
                  </span>
                </div>
              </div>
            </div>
            <div className="p-3 rounded-2xl border text-xs flex items-start gap-2" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
              <Icon name="shield" size={16} className="text-[#059669] shrink-0 mt-0.5" />
              <span>Moderation note: Listings are automatically checked for duplicate photos, contact spam, and DPDP compliance.</span>
            </div>
          </div>
        )}
      </div>

      <div className="p-4 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
        {wizardError && (
          <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs font-semibold text-[#DC2626]">
            {wizardError}
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            if (step === 7 && !normalizeIndianWhatsAppDigits(hostPhone)) {
              setWizardError('Please enter your real 10-digit Indian WhatsApp / Call number so seekers can reach you directly.');
              return;
            }
            if (step < totalSteps) {
              setWizardError('');
              setStep(step + 1);
            } else {
              void handleFinalPublish();
            }
          }}
          disabled={(step === 5 && (photos.length < 3 || photoUploadBusy)) || publishBusy}
          className="w-full h-12 rounded-full btn-trust-3d font-bold text-sm disabled:opacity-40"
        >
          {step < totalSteps ? 'Continue' : publishBusy ? 'Publishing Live...' : 'Publish Listing Live'}
        </button>
      </div>
    </div>
  );
};
