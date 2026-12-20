import type { SmsEncoding } from '../../domain/comms.js'

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
)
/** Extension table characters cost two septets. */
const GSM_EXT = new Set('^{}\\[~]|€\f')

export interface Segmentation {
  encoding: SmsEncoding
  /** Septets for GSM-7, UTF-16 code units for UCS-2. */
  length: number
  segments: number
  perSegment: number
  charsLeft: number
}

export function segmentSms(body: string): Segmentation {
  let septets = 0
  let gsm = true
  for (const ch of body) {
    if (GSM_BASIC.has(ch)) septets += 1
    else if (GSM_EXT.has(ch)) septets += 2
    else {
      gsm = false
      break
    }
  }
  const encoding: SmsEncoding = gsm ? 'gsm7' : 'ucs2'
  const length = gsm ? septets : body.length
  const [single, multi] = gsm ? [160, 153] : [70, 67]
  const segments = length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi)
  const perSegment = segments <= 1 ? single : multi
  const capacity = segments <= 1 ? single : segments * multi
  return { encoding, length, segments, perSegment, charsLeft: capacity - length }
}
