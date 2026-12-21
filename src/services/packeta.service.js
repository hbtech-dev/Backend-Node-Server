const https = require('https');
const AppError = require('../utils/appError');

const DEFAULT_CARRIERS_BY_COUNTRY = {
  // Primary options requested by user from Packeta Home Delivery table
  // Note: Packeta is ALWAYS the parent courier on Temu for Z... tracking numbers so Temu pulls live Packeta delivery status
  BG: { id: 4015, name: "BG Speedy HD", code: "speedy", phonePrefix: "+359", temuCourier: "Packeta" },
  GR: { id: 27954, name: "Elta HD", code: "elta", phonePrefix: "+30", temuCourier: "Packeta" },
  HR: { id: 4634, name: "HR Post HD", code: "hrpost", phonePrefix: "+385", temuCourier: "Packeta" },
  PL: { id: 1406, name: "DPD HD", code: "dpd", phonePrefix: "+48", temuCourier: "Packeta" },
  SI: { id: 19515, name: "SI Post HD", code: "sipost", phonePrefix: "+386", temuCourier: "Packeta" },
  CZ: { id: 106, name: "Packeta HD", code: "packeta_cz", phonePrefix: "+420", temuCourier: "Packeta" },
  SK: { id: 131, name: "Packeta HD", code: "packeta_sk", phonePrefix: "+421", temuCourier: "Packeta" },
  RO: { id: 762, name: "Fan Courier HD", code: "fancourier", phonePrefix: "+40", temuCourier: "Packeta" },
  HU: { id: 3828, name: "Express One HD", code: "expressone", phonePrefix: "+36", temuCourier: "Packeta" },
  LV: { id: 5063, name: "LV Omniva HD", code: "omniva_lv", phonePrefix: "+371", temuCourier: "Packeta" },
  EE: { id: 5060, name: "EE Omniva HD", code: "omniva_ee", phonePrefix: "+372", temuCourier: "Omniva" },
  PT: { id: 4655, name: "PT MRW HD", code: "mrw_pt", phonePrefix: "+351", temuCourier: "Packeta" },
  CH: { id: 29738, name: "CH Post HD", code: "chpost", phonePrefix: "+41", temuCourier: "Packeta" },
  DK: { id: 4993, name: "DK Post HD", code: "postnord", phonePrefix: "+45", temuCourier: "Packeta" },
  // Additional European Home Delivery options
  LT: { id: 5065, name: "LT Omniva HD", code: "omniva_lt", phonePrefix: "+370", temuCourier: "Packeta" },
  AT: { id: 6830, name: "AT DPD HD", code: "dpd_at", phonePrefix: "+43", temuCourier: "Packeta" },
  DE: { id: 13613, name: "DE Home Delivery HD", code: "packeta_de", phonePrefix: "+49", temuCourier: "Packeta" },
  IT: { id: 9103, name: "IT Bartolini Home", code: "bartolini", phonePrefix: "+39", temuCourier: "Packeta" },
  ES: { id: 4638, name: "ES Correos HD", code: "correos", phonePrefix: "+34", temuCourier: "Correos" },
  FR: { id: 4309, name: "FR Colissimo HD", code: "colissimo", phonePrefix: "+33", temuCourier: "Packeta" },
  NL: { id: 8000, name: "NL DHL HD", code: "dhl_nl", phonePrefix: "+31", temuCourier: "Packeta" },
  BE: { id: 7909, name: "BE Belgická pošta HD", code: "bpost", phonePrefix: "+32", temuCourier: "Packeta" },
  SE: { id: 4827, name: "SE Post Nord HD", code: "postnord_se", phonePrefix: "+46", temuCourier: "Packeta" },
  FI: { id: 4830, name: "FI Post Nord HD", code: "postnord_fi", phonePrefix: "+358", temuCourier: "Packeta" },
  IE: { id: 24810, name: "IE FedEx HD Connect Plus", code: "fedex_ie", phonePrefix: "+353", temuCourier: "Packeta" },
  LU: { id: 8125, name: "LU Lucemburská pošta HD", code: "post_lu", phonePrefix: "+352", temuCourier: "Packeta" },
  GB: { id: 4856, name: "GB Royal Mail 24 HD", code: "royalmail_gb", phonePrefix: "+44", temuCourier: "Packeta" }
};

const ALTERNATIVE_CARRIERS = {
  BG: [{ id: 4015, name: "BG Speedy HD", temuCourier: "Packeta" }, { id: 19469, name: "BG Econt HD", temuCourier: "Packeta" }],
  GR: [{ id: 27954, name: "Elta HD", temuCourier: "Packeta" }, { id: 17465, name: "GR Speedex and ACS HD", temuCourier: "Packeta" }],
  HR: [{ id: 4634, name: "HR Post HD", temuCourier: "Packeta" }, { id: 10618, name: "HR Overseas HD", temuCourier: "Packeta" }],
  PL: [{ id: 1406, name: "DPD HD", temuCourier: "Packeta" }, { id: 3603, name: "PL InPost HD", temuCourier: "Packeta" }],
  SI: [{ id: 19515, name: "SI Post HD", temuCourier: "Packeta" }, { id: 25004, name: "Express One HD", temuCourier: "Packeta" }],
  RO: [{ id: 762, name: "Fan Courier HD", temuCourier: "Packeta" }, { id: 7397, name: "RO Sameday HD", temuCourier: "Packeta" }],
  HU: [{ id: 3828, name: "Express One HD", temuCourier: "Packeta" }, { id: 763, name: "HU Magyar Post HD", temuCourier: "Packeta" }],
  CH: [{ id: 29738, name: "CH Post HD", temuCourier: "Packeta" }]
};

function postXml(xml) {
  return new Promise((resolve, reject) => {
    const req = https.request('https://www.zasilkovna.cz/api/rest', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/xml',
        'Content-Length': Buffer.byteLength(xml)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.write(xml);
    req.end();
  });
}

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatPhoneForCountry(rawPhone, country) {
  const c = (country || 'DE').toUpperCase();
  const cfg = DEFAULT_CARRIERS_BY_COUNTRY[c] || { phonePrefix: '+49' };
  const prefix = cfg.phonePrefix;
  
  if (!rawPhone || !String(rawPhone).trim()) {
    return prefix + '987654321';
  }
  
  let cleaned = String(rawPhone).trim().replace(/[^0-9+]/g, '');
  if (cleaned.startsWith('+')) {
    return cleaned;
  }
  if (cleaned.startsWith('00')) {
    return '+' + cleaned.slice(2);
  }
  if (cleaned.startsWith('0')) {
    return prefix + cleaned.slice(1);
  }
  if (cleaned.startsWith(prefix.replace('+', ''))) {
    return '+' + cleaned;
  }
  return prefix + cleaned;
}

function splitFullName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) {
    return { name: 'Customer', surname: 'Eder' };
  }
  if (parts.length === 1) {
    return { name: parts[0], surname: '.' };
  }
  const name = parts[0];
  const surname = parts.slice(1).join(' ');
  return { name, surname };
}

function parseAddress(order) {
  let street = (order.streetName || '').trim();
  let houseNumber = (order.houseNumber || '').trim();
  const fullAddr = (order.address || '').trim();
  
  if (!street && fullAddr) {
    const match = fullAddr.match(/^(.+?)\s+(\d+[a-zA-Z0-9\/\-\s]*)$/);
    if (match) {
      street = match[1].trim();
      houseNumber = match[2].trim();
    } else {
      street = fullAddr;
      houseNumber = '1';
    }
  }
  if (!street) street = 'Main Street';
  if (!houseNumber) houseNumber = '1';
  
  return { street, houseNumber };
}

/**
 * Create a Packet in Packeta System
 */
async function createPacket({ order, user, carrierId, weight, senderLabel }) {
  const apiPassword = (user && user.packetaIntegration && user.packetaIntegration.apiPassword) ||
                      process.env.PACKETA_API_PASSWORD ||
                      'ec486a9b163632ebedcfd2d081343eee';
  const eshop = senderLabel ||
                (user && user.packetaIntegration && user.packetaIntegration.senderLabel) ||
                process.env.PACKETA_SENDER_LABEL ||
                'EDER UG';

  const country = (order.country || 'DE').toUpperCase();
  if (country === 'CH') {
    throw new AppError('Switzerland (CH) is outside the EU customs union. Packeta Swiss Post customs clearance is not activated for this account. Please ship this order via DHL.', 400);
  }

  const carrierConfig = DEFAULT_CARRIERS_BY_COUNTRY[country] || DEFAULT_CARRIERS_BY_COUNTRY['DE'];

  // Validate and sanitize carrierId:
  // If carrierId is empty, or is the bogus Temu ID 141252268, or is the fallback Speedy 4015 for a non-BG country,
  // or is the Danish Post 4993 for a non-DK country, automatically resolve to verified Home Delivery carrier ID!
  let finalCarrierId = carrierId;
  if (!finalCarrierId ||
      String(finalCarrierId) === '141252268' ||
      (String(finalCarrierId) === '4015' && country !== 'BG') ||
      (String(finalCarrierId) === '4993' && country !== 'DK')) {
    finalCarrierId = carrierConfig.id;
  }
  const carrierName = carrierConfig.name;

  const { name, surname } = splitFullName(order.recipientName || order.name);
  const { street, houseNumber } = parseAddress(order);
  const phone = formatPhoneForCountry(order.phone, country);
  const email = (order.email || (user && user.contactEmail) || (user && user.email) || 'edergmbh01@gmail.com').trim();
  const city = (order.cityName || order.city || 'City').trim();
  const zip = (order.postcode || order.zip || '1000').trim();
  
  let numWeight = parseFloat(weight || order.weight || '0.3');
  if (isNaN(numWeight) || numWeight <= 0) numWeight = 0.3;
  if (numWeight > 30) numWeight = 30;

  let numValue = parseFloat(order.price || '25.0');
  if (isNaN(numValue) || numValue <= 0) numValue = 25.0;

  const orderNumber = String(order.orderNum || order.id || ('ORD-' + Date.now())).trim();

  const xml = `
<createPacket>
    <apiPassword>${escapeXml(apiPassword)}</apiPassword>
    <packetAttributes>
        <number>${escapeXml(orderNumber)}</number>
        <name>${escapeXml(name)}</name>
        <surname>${escapeXml(surname)}</surname>
        <email>${escapeXml(email)}</email>
        <phone>${escapeXml(phone)}</phone>
        <addressId>${finalCarrierId}</addressId>
        <street>${escapeXml(street)}</street>
        <houseNumber>${escapeXml(houseNumber)}</houseNumber>
        <city>${escapeXml(city)}</city>
        <zip>${escapeXml(zip)}</zip>
        <weight>${numWeight.toFixed(2)}</weight>
        <value>${numValue.toFixed(2)}</value>
        <currency>EUR</currency>
        <eshopId>${escapeXml(eshop)}</eshopId>
    </packetAttributes>
</createPacket>
  `.trim();

  const res = await postXml(xml);
  const resText = res.body;

  if (resText.includes('<status>ok</status>')) {
    const idMatch = resText.match(/<id>(\d+)<\/id>/);
    const barcodeMatch = resText.match(/<barcode>([^<]+)<\/barcode>/);
    const barcodeTextMatch = resText.match(/<barcodeText>([^<]+)<\/barcodeText>/);

    const packetId = idMatch ? idMatch[1] : '';
    const barcode = barcodeMatch ? barcodeMatch[1] : ('Z' + packetId);
    const barcodeText = barcodeTextMatch ? barcodeTextMatch[1] : barcode;

    // For Estonia (EE -> Omniva CC...EE) and Spain (ES -> Correos), fetch the assigned external courier tracking number immediately for Temu
    let externalTrackingCode = '';
    if ((country === 'EE' || country === 'ES') && packetId) {
      try {
        const ext = await getPacketCourierNumber(packetId, user, true);
        if (ext && ext.courierNumber) {
          externalTrackingCode = ext.courierNumber;
        }
      } catch (_) {}
    }

    return {
      success: true,
      packetId,
      barcode,
      barcodeText,
      trackingNumber: barcode,
      externalTrackingCode,
      carrierId: finalCarrierId,
      carrierName,
      temuCourier: (country === 'EE' && externalTrackingCode)
        ? 'Omniva'
        : (country === 'ES' && externalTrackingCode)
          ? 'Correos'
          : (carrierConfig.temuCourier || carrierName),
      country,
      trackingUrl: `https://tracking.packeta.com/en/?id=${barcode}`
    };
  }

  // Parse fault description with detailed attributes if available
  let faultDesc = '';
  const detailMatch = resText.match(/<detail>([\s\S]*?)<\/detail>/);
  if (detailMatch) {
    const faultTexts = [];
    const innerFaultRegex = /<fault>([^<]+)<\/fault>/g;
    let m;
    while ((m = innerFaultRegex.exec(detailMatch[1])) !== null) {
      const txt = m[1].trim();
      if (txt && !faultTexts.includes(txt)) {
        faultTexts.push(txt);
      }
    }
    if (faultTexts.length > 0) {
      faultDesc = faultTexts.join('; ');
    }
  }

  if (!faultDesc) {
    const stringMatch = resText.match(/<string>([^<]+)<\/string>/);
    const faultMatch = resText.match(/<fault>([^<]+)<\/fault>/);
    faultDesc = stringMatch ? stringMatch[1] : (faultMatch ? faultMatch[1] : 'Packet creation failed');
  }

  throw new AppError(`Packeta Error: ${faultDesc || 'Failed to create Packeta shipment'}`, 400);
}

/**
 * Fetch Base64 PDF Label
 */
async function getPacketLabelPdf(packetId, user, format = 'A6 on A6', offset = 0) {
  const apiPassword = (user && user.packetaIntegration && user.packetaIntegration.apiPassword) ||
                      process.env.PACKETA_API_PASSWORD ||
                      'ec486a9b163632ebedcfd2d081343eee';

  const xml = `
<packetLabelPdf>
    <apiPassword>${escapeXml(apiPassword)}</apiPassword>
    <packetId>${escapeXml(packetId)}</packetId>
    <format>${escapeXml(format)}</format>
    <offset>${offset}</offset>
</packetLabelPdf>
  `.trim();

  const res = await postXml(xml);
  const resText = res.body;

  if (resText.includes('<status>ok</status>')) {
    const resultMatch = resText.match(/<result>([A-Za-z0-9+\/=]+)<\/result>/);
    if (resultMatch) {
      return {
        success: true,
        base64Pdf: resultMatch[1],
        buffer: Buffer.from(resultMatch[1], 'base64')
      };
    }
  }

  const faultMatch = resText.match(/<fault>([\s\S]*?)<\/fault>/);
  const faultDesc = faultMatch ? faultMatch[1].replace(/<[^>]+>/g, ' ').trim() : 'Failed to retrieve label PDF';
  throw new AppError(`Packeta Error: ${faultDesc}`, 400);
}

/**
 * Cancel a Packet
 */
async function cancelPacket(packetId, user) {
  const apiPassword = (user && user.packetaIntegration && user.packetaIntegration.apiPassword) ||
                      process.env.PACKETA_API_PASSWORD ||
                      'ec486a9b163632ebedcfd2d081343eee';

  const xml = `
<cancelPacket>
    <apiPassword>${escapeXml(apiPassword)}</apiPassword>
    <packetId>${escapeXml(packetId)}</packetId>
</cancelPacket>
  `.trim();

  const res = await postXml(xml);
  return res.body.includes('<status>ok</status>');
}

/**
 * Fetch Carriers Feed JSON
 */
async function fetchCarriers(apiKey) {
  const key = apiKey || process.env.PACKETA_API_KEY || 'ec486a9b163632eb';
  const url = `https://pickup-point.api.packeta.com/v5/${key}/carrier/json`;

  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json);
        } catch (e) {
          reject(new Error('Failed to parse carrier JSON: ' + e.message));
        }
      });
    }).on('error', reject);
  });
}

/**
 * Query current status of a Packet from Packeta API
 */
async function getPacketStatus(packetId, user) {
  const apiPassword = (user && user.packetaIntegration && user.packetaIntegration.apiPassword) ||
                      process.env.PACKETA_API_PASSWORD ||
                      'ec486a9b163632ebedcfd2d081343eee';

  const cleanId = String(packetId || '').replace(/^Z/i, '').trim();
  if (!cleanId) return null;

  const xml = `
<packetStatus>
    <apiPassword>${escapeXml(apiPassword)}</apiPassword>
    <packetId>${escapeXml(cleanId)}</packetId>
</packetStatus>
  `.trim();

  try {
    const res = await postXml(xml);
    const resText = res.body;

    if (resText.includes('<status>ok</status>')) {
      const codeMatch = resText.match(/<statusCode>(\d+)<\/statusCode>/);
      const textMatch = resText.match(/<codeText>([^<]+)<\/codeText>/);
      const statusTextMatch = resText.match(/<statusText>([\s\S]*?)<\/statusText>/);
      const carrierMatch = resText.match(/<carrierName>([^<]+)<\/carrierName>/);
      const extTrackingMatch = resText.match(/<externalTrackingCode>([^<]+)<\/externalTrackingCode>/);
      const dateTimeMatch = resText.match(/<dateTime>([^<]+)<\/dateTime>/);
      const isReturningMatch = resText.match(/<isReturning>([^<]*)<\/isReturning>/);

      const statusCode = codeMatch ? codeMatch[1] : '';
      const codeText = textMatch ? textMatch[1].trim() : '';
      const rawStatusText = statusTextMatch ? statusTextMatch[1] : '';
      // Decode XML entities first so escaped HTML links (<br>, <a>...</a>) can be stripped cleanly
      const decodedStatusText = rawStatusText
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'");
      const statusText = decodedStatusText
        .replace(/<br\s*\/?>\s*Display tracking:[\s\S]*$/i, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const externalTrackingCode = extTrackingMatch ? extTrackingMatch[1].trim() : '';
      const dateTime = dateTimeMatch ? dateTimeMatch[1].trim() : '';
      const rawReturning = isReturningMatch ? isReturningMatch[1].trim().toLowerCase() : '';
      const isReturning = rawReturning === '1' || rawReturning === 'true';

      // statusCode map:
      // '1': 'received data' (created label, awaiting physical package handover)
      // '2': 'arrived' (arrived at Packeta depot)
      // '3': 'prepared for departure'
      // '4': 'departed' / in transit
      // '5': 'ready for pickup'
      // '6': 'handed to carrier' (handed over to external local carrier, e.g., Omniva/DPD/Correos)
      // '7': 'delivered'
      // '9': 'return posted' (returning to sender)
      // '10': 'returned'
      // '11': 'cancelled'
      const isDispatched = ['2', '3', '4', '5', '6', '7'].includes(statusCode);
      const isCancelled = statusCode === '11' || statusCode === '10';

      return {
        success: true,
        statusCode,
        codeText,
        statusText,
        isDispatched,
        isCancelled,
        isReturning,
        dateTime,
        externalTrackingCode,
        carrierName: carrierMatch ? carrierMatch[1].trim() : ''
      };
    }
  } catch (err) {
    console.warn(`Packeta packetStatus error for ${packetId}:`, err.message);
  }
  return null;
}

/**
 * Fetch external local carrier tracking number (e.g. Omniva CC...EE for Estonia) via Packeta packetCourierNumberV2
 */
async function getPacketCourierNumber(packetId, user, retryOnce = false) {
  const apiPassword = (user && user.packetaIntegration && user.packetaIntegration.apiPassword) ||
                      process.env.PACKETA_API_PASSWORD ||
                      'ec486a9b163632ebedcfd2d081343eee';

  const cleanId = String(packetId || '').replace(/^Z/i, '').trim();
  if (!cleanId) return null;

  const queryOnce = async () => {
    const xml = `
<packetCourierNumberV2>
    <apiPassword>${escapeXml(apiPassword)}</apiPassword>
    <packetId>${escapeXml(cleanId)}</packetId>
</packetCourierNumberV2>
    `.trim();
    const res = await postXml(xml);
    const resText = res.body || '';
    if (resText.includes('<status>ok</status>')) {
      const numMatch = resText.match(/<courierNumber>([^<]+)<\/courierNumber>/);
      const cidMatch = resText.match(/<carrierId>([^<]+)<\/carrierId>/);
      const cnameMatch = resText.match(/<carrierName>([^<]+)<\/carrierName>/);
      const courierNumber = numMatch ? numMatch[1].trim() : '';
      if (courierNumber) {
        return {
          success: true,
          courierNumber,
          carrierId: cidMatch ? cidMatch[1].trim() : '',
          carrierName: cnameMatch ? cnameMatch[1].trim() : ''
        };
      }
    }
    return null;
  };

  try {
    let found = await queryOnce();
    if (!found && retryOnce) {
      await new Promise((r) => setTimeout(r, 900));
      found = await queryOnce();
    }
    if (found) return found;

    // Fallback: inspect packetStatus for externalTrackingCode, Omniva CC...EE, or "Tracking number: ..." text (e.g. ES Correos)
    const pStatus = await getPacketStatus(cleanId, user);
    if (pStatus && pStatus.success) {
      const ext =
        pStatus.externalTrackingCode ||
        (pStatus.statusText && (
          pStatus.statusText.match(/\b(CC[A-Z0-9]+EE)\b/i)?.[1] ||
          pStatus.statusText.match(/Tracking number:\s*([A-Z0-9]{10,25})/i)?.[1] ||
          ''
        )) ||
        '';
      if (ext) {
        return {
          success: true,
          courierNumber: ext.trim(),
          carrierId: '',
          carrierName: pStatus.carrierName || 'Local Carrier'
        };
      }
    }
  } catch (err) {
    console.warn(`Packeta packetCourierNumberV2 error for ${packetId}:`, err.message);
  }
  return null;
}

module.exports = {
  DEFAULT_CARRIERS_BY_COUNTRY,
  ALTERNATIVE_CARRIERS,
  createPacket,
  getPacketLabelPdf,
  cancelPacket,
  fetchCarriers,
  getPacketStatus,
  getPacketCourierNumber
};
