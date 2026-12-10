/**
 * Core MIS Business Logic & Decision Support Engine for BloodBridge
 * - Haversine geolocation distance calculation
 * - 84-day (12-week) donor eligibility cycle
 * - ABO/Rh compatibility matrix (Whole blood RBC & Platelet)
 * - Multi-stage dispatch evaluation funnel
 */

const COOLDOWN_DAYS = 84;
const BLOOD_TYPES = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];

/**
 * Red Blood Cell (Hồng cầu) compatibility: Recipient -> Compatible Donor blood types
 */
const RBC_COMPATIBILITY = {
  'O-': ['O-'],
  'O+': ['O-', 'O+'],
  'A-': ['O-', 'A-'],
  'A+': ['O-', 'O+', 'A-', 'A+'],
  'B-': ['O-', 'B-'],
  'B+': ['O-', 'O+', 'B-', 'B+'],
  'AB-': ['O-', 'A-', 'B-', 'AB-'],
  'AB+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+']
};

/**
 * Platelet (Tiểu cầu) plasma compatibility: Recipient -> Compatible Donor ABO/Rh
 * (AB is universal platelet donor; Rh- compatible with both, simplified clinically for dispatch)
 */
const PLATELET_COMPATIBILITY = {
  'O-': ['O-', 'A-', 'B-', 'AB-'],
  'O+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'A-': ['A-', 'AB-'],
  'A+': ['A-', 'A+', 'AB-', 'AB+'],
  'B-': ['B-', 'AB-'],
  'B+': ['B-', 'B+', 'AB-', 'AB+'],
  'AB-': ['AB-'],
  'AB+': ['AB-', 'AB+']
};

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance in kilometers between two GPS points.
 */
function calculateDistanceKm(lat1, lng1, lat2, lng2) {
  if (
    !Number.isFinite(Number(lat1)) ||
    !Number.isFinite(Number(lng1)) ||
    !Number.isFinite(Number(lat2)) ||
    !Number.isFinite(Number(lng2))
  ) {
    return null;
  }
  const R = 6371; // Earth mean radius in km
  const dLat = toRadians(Number(lat2) - Number(lat1));
  const dLng = toRadians(Number(lng2) - Number(lng1));
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(Number(lat1))) *
      Math.cos(toRadians(Number(lat2))) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * Checks blood group match under 'exact' or 'compatible' rule.
 */
function isBloodMatch(donorType, requestedType, component = 'whole_blood', matchMode = 'exact') {
  if (!BLOOD_TYPES.includes(donorType) || !BLOOD_TYPES.includes(requestedType)) {
    return false;
  }
  if (matchMode === 'exact') {
    return donorType === requestedType;
  }
  const matrix = component === 'platelet' ? PLATELET_COMPATIBILITY : RBC_COMPATIBILITY;
  const acceptedDonors = matrix[requestedType] || [requestedType];
  return acceptedDonors.includes(donorType);
}

/**
 * Evaluates whether a donor satisfies the 84-day minimum interval since last donation.
 */
function evaluateEligibility(lastDonationDate, referenceDate = new Date(), cooldownDays = COOLDOWN_DAYS) {
  if (!lastDonationDate) {
    return {
      eligible: true,
      daysSinceLast: null,
      daysRemaining: 0,
      nextEligibleDate: null,
      progressPct: 100,
      reason: 'Chưa từng hiến hoặc đã sẵn sàng hiến lần đầu'
    };
  }

  const last = new Date(lastDonationDate);
  if (Number.isNaN(last.getTime())) {
    return {
      eligible: true,
      daysSinceLast: null,
      daysRemaining: 0,
      nextEligibleDate: null,
      progressPct: 100,
      reason: 'Sẵn sàng hiến máu'
    };
  }

  // Compare UTC date days consistently to avoid timezone drift
  const refDay = Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), referenceDate.getUTCDate());
  const lastDay = Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate());
  const diffDays = Math.floor((refDay - lastDay) / 86400000);

  if (diffDays < 0) {
    return {
      eligible: false,
      daysSinceLast: 0,
      daysRemaining: cooldownDays,
      nextEligibleDate: new Date(lastDay + cooldownDays * 86400000).toISOString().slice(0, 10),
      progressPct: 0,
      reason: 'Ngày hiến gần nhất không hợp lệ (ở tương lai)'
    };
  }

  const daysRemaining = Math.max(0, cooldownDays - diffDays);
  const nextEligibleDate = new Date(lastDay + cooldownDays * 86400000).toISOString().slice(0, 10);
  const progressPct = Math.min(100, Math.round((diffDays / cooldownDays) * 100));
  const eligible = diffDays >= cooldownDays;

  return {
    eligible,
    daysSinceLast: diffDays,
    daysRemaining,
    nextEligibleDate,
    progressPct,
    reason: eligible
      ? `Đủ điều kiện (${diffDays} ngày kể từ lần hiến gần nhất >= ${cooldownDays} ngày)`
      : `Đang trong chu kỳ hồi phục (${diffDays}/${cooldownDays} ngày, còn ${daysRemaining} ngày)`
  };
}

/**
 * Multi-stage MIS DSS candidate evaluation funnel:
 * Stage 1: All donors in database
 * Stage 2: Compatible blood type
 * Stage 3: Eligible (>= 84 days & available)
 * Stage 4: Within radius_km from target hospital
 */
function evaluateDispatchCandidates(donors, hospital, params, referenceDate = new Date()) {
  const {
    blood_type,
    component = 'whole_blood',
    radius_km = 5,
    match_mode = 'exact'
  } = params;

  const targetRadius = Number(radius_km) || 5;
  const matched = [];
  const excluded = [];

  let bloodMatchedCount = 0;
  let eligibleCount = 0;
  let radiusMatchedCount = 0;

  for (const donor of donors) {
    const distanceKm = calculateDistanceKm(hospital.lat, hospital.lng, donor.lat, donor.lng);
    const eligibility = evaluateEligibility(donor.last_donation_date, referenceDate, COOLDOWN_DAYS);
    const bloodOk = isBloodMatch(donor.blood_type, blood_type, component, match_mode);
    const availableOk = Boolean(donor.is_available);
    const withinRadius = distanceKm !== null && distanceKm <= targetRadius;

    let stageFailed = null;
    let excludeReason = null;

    if (!bloodOk) {
      stageFailed = 'blood_type';
      excludeReason = `Nhóm máu ${donor.blood_type} không khớp yêu cầu ${blood_type} (${match_mode === 'exact' ? 'trùng khớp' : 'tương thích'})`;
    } else {
      bloodMatchedCount += 1;
      if (!availableOk) {
        stageFailed = 'availability';
        excludeReason = 'Người hiến đang bật trạng thái tạm nghỉ';
      } else if (!eligibility.eligible) {
        stageFailed = 'cooldown_84d';
        excludeReason = eligibility.reason;
      } else {
        eligibleCount += 1;
        if (!withinRadius) {
          stageFailed = 'radius';
          excludeReason =
            distanceKm === null
              ? 'Chưa có tọa độ GPS'
              : `Ngoài bán kính ${targetRadius} km (cách ${distanceKm} km)`;
        } else {
          radiusMatchedCount += 1;
        }
      }
    }

    const enriched = {
      ...donor,
      distance_km: distanceKm,
      eligibility,
      blood_match: bloodOk,
      within_radius: withinRadius,
      matched: stageFailed === null,
      stage_failed: stageFailed,
      exclude_reason: excludeReason,
      match_reason:
        stageFailed === null
          ? `${donor.blood_type} phù hợp • ${eligibility.daysSinceLast ?? 'Chưa hiến'} ngày • Cách ${distanceKm} km`
          : excludeReason
    };

    if (enriched.matched) {
      matched.push(enriched);
    } else {
      excluded.push(enriched);
    }
  }

  // Sort matched donors nearest first
  matched.sort((a, b) => (a.distance_km ?? 999) - (b.distance_km ?? 999));
  excluded.sort((a, b) => (a.distance_km ?? 999) - (b.distance_km ?? 999));

  return {
    funnel: {
      total_checked: donors.length,
      blood_matched_count: bloodMatchedCount,
      eligible_count: eligibleCount,
      radius_matched_count: radiusMatchedCount
    },
    matched,
    excluded
  };
}

module.exports = {
  COOLDOWN_DAYS,
  BLOOD_TYPES,
  RBC_COMPATIBILITY,
  PLATELET_COMPATIBILITY,
  calculateDistanceKm,
  isBloodMatch,
  evaluateEligibility,
  evaluateDispatchCandidates
};
