'use strict';
// Détection du type réel d'un fichier par ses premiers octets (on ne fait pas confiance au nom/MIME).
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  const hex = buf.subarray(0, 12).toString('hex');
  const ascii = buf.subarray(0, 12).toString('latin1');
  if (hex.startsWith('ffd8ff')) return 'image';
  if (hex.startsWith('89504e470d0a1a0a')) return 'image';
  if (ascii.startsWith('GIF8')) return 'image';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image';
  if (ascii.slice(4, 8) === 'ftyp') return 'video'; // MP4 / MOV / M4V
  if (hex.startsWith('1a45dfa3')) return 'video'; // WebM
  if (ascii.startsWith('ID3')) return 'audio';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0) return 'audio'; // trame MPEG audio
  return null;
}
function ext(buf, kind) {
  const hex = buf.subarray(0, 4).toString('hex');
  const ascii = buf.subarray(0, 12).toString('latin1');
  if (kind === 'image') return hex.startsWith('ffd8') ? 'jpg' : hex.startsWith('8950') ? 'png' : ascii.startsWith('GIF') ? 'gif' : 'webp';
  if (kind === 'video') return hex === '1a45dfa3' ? 'webm' : 'mp4';
  return 'mp3';
}
const LIMITS = { image: 5 * 1024 * 1024, video: 40 * 1024 * 1024, audio: 20 * 1024 * 1024 };
module.exports = { sniff, ext, LIMITS };
