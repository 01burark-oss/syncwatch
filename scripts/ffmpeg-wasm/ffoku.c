// SyncWatch: FFmpeg'in dosya okuyucuları ve çözücüleri için küçük bir arayüz.
// web/ffoynat-isci.js (Web Worker) kullanır. Dosya JS tarafından eşzamanlı okunur;
// görüntü ve ses kareleri istendikçe tek tek çözülür (paketler izlere ayrılıp sırada bekler).
#include <emscripten.h>
#include <string.h>
#include "libavcodec/avcodec.h"
#include "libavformat/avformat.h"
#include "libavutil/display.h"
#include "libavutil/imgutils.h"
#include "libavutil/opt.h"
#include "libavutil/pixdesc.h"
#include "libswresample/swresample.h"
#include "libswscale/swscale.h"

#define E EMSCRIPTEN_KEEPALIVE
#define IO_BUF 65536
#define AUDIO_RATE 48000
#define QUEUE_MAX (96 * 1024 * 1024)

EM_JS(int, js_read, (double pos, uint8_t *p, int n), { return Module.oku(pos, p, n); });
EM_JS(double, js_size, (void), { return Module.boyut(); });

typedef struct Node { AVPacket *pkt; struct Node *next; } Node;
typedef struct Track {
  int idx, eof, drained;
  AVCodecContext *dec;
  Node *head, *tail;
  int64_t bytes;
  AVFrame *frame;
  double next;   // zaman damgası olmayan kareler için beklenen zaman (sn)
} Track;

static AVFormatContext *fc;
static AVIOContext *io;
static int64_t iopos;
static Track V, A;
static struct SwsContext *sws;
static SwrContext *swr;
static int swr_rate, swr_fmt;
static AVChannelLayout swr_layout;
static AVFrame *out;          // yuv420p'ye çevrilmiş kare
static float *abuf; static int abuf_cap;
static double skip_to = -1;   // sarma hedefi: bundan önce biten kareler atılır
static double start_s;
static double v_pts, a_pts;
static int v_w, v_h, a_n, demux_eof, rot;
static char err_[256];

static int rd(void *o, uint8_t *b, int n) {
  int r = js_read((double)iopos, b, n);
  if (r == 0) return AVERROR_EOF;
  if (r < 0) return AVERROR(EIO);
  iopos += r;
  return r;
}
static int64_t sk(void *o, int64_t off, int wh) {
  int64_t size = (int64_t)js_size();
  if (wh & AVSEEK_SIZE) return size;
  wh &= ~AVSEEK_FORCE;
  int64_t p = wh == SEEK_CUR ? iopos + off : wh == SEEK_END ? size + off : off;
  if (p < 0) return AVERROR(EINVAL);
  return iopos = p;
}

static void qflush(Track *t) {
  while (t->head) { Node *n = t->head; t->head = n->next; av_packet_free(&n->pkt); av_free(n); }
  t->tail = NULL; t->bytes = 0; t->eof = 0; t->drained = 0; t->next = -1;
}

static int track_open(Track *t, int idx) {
  memset(t, 0, sizeof *t);
  t->idx = -1; t->next = -1;
  if (idx < 0) return -1;
  AVStream *s = fc->streams[idx];
  const AVCodec *c = avcodec_find_decoder(s->codecpar->codec_id);
  if (!c) return AVERROR_DECODER_NOT_FOUND;
  t->dec = avcodec_alloc_context3(c);
  avcodec_parameters_to_context(t->dec, s->codecpar);
  t->dec->pkt_timebase = s->time_base;
  t->dec->workaround_bugs = FF_BUG_AUTODETECT;
  int r = avcodec_open2(t->dec, c, NULL);
  if (r < 0) { avcodec_free_context(&t->dec); return r; }
  t->frame = av_frame_alloc();
  t->idx = idx;
  return 0;
}

E const char *ff_err(int e) { av_strerror(e, err_, sizeof err_); return err_; }

// Dosyayı aç. only_audio: görüntü tarayıcıda, yalnızca ses çözülecek (sescoz.js).
// 0: tamam, eksi: FFmpeg hatası.
E int ff_open(const char *name, int only_audio) {
  av_log_set_level(AV_LOG_ERROR);
  iopos = 0;
  uint8_t *b = av_malloc(IO_BUF);
  io = avio_alloc_context(b, IO_BUF, 0, NULL, rd, NULL, sk);
  fc = avformat_alloc_context();
  fc->pb = io;
  fc->flags |= AVFMT_FLAG_CUSTOM_IO | AVFMT_FLAG_GENPTS;
  int r = avformat_open_input(&fc, name, NULL, NULL);
  if (r < 0) return r;
  r = avformat_find_stream_info(fc, NULL);
  if (r < 0) return r;
  int vi = av_find_best_stream(fc, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
  if (vi >= 0 && (fc->streams[vi]->disposition & AV_DISPOSITION_ATTACHED_PIC)) vi = -1;
  if (vi < 0 && !only_audio) return AVERROR_STREAM_NOT_FOUND;
  r = track_open(&V, only_audio ? -1 : vi);
  if (r < 0 && !only_audio) return r;
  const AVCodec *ac = NULL;
  int ai = av_find_best_stream(fc, AVMEDIA_TYPE_AUDIO, -1, vi, &ac, 0);
  r = track_open(&A, ai);
  if (r < 0 && only_audio) return ai < 0 ? AVERROR_STREAM_NOT_FOUND : r;
  for (unsigned i = 0; i < fc->nb_streams; i++)
    if ((int)i != V.idx && (int)i != A.idx) fc->streams[i]->discard = AVDISCARD_ALL;
  start_s = fc->start_time != AV_NOPTS_VALUE ? fc->start_time / (double)AV_TIME_BASE : 0;
  if (only_audio) return 0;
  const AVPacketSideData *sd = av_packet_side_data_get(fc->streams[vi]->codecpar->coded_side_data,
    fc->streams[vi]->codecpar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
  if (sd && sd->size >= 36) {
    double a = av_display_rotation_get((const int32_t *)sd->data);
    if (a == a) rot = ((int)(-a + 360.5)) % 360 / 90 * 90;
  }
  return 0;
}

E double ff_duration(void) {
  double d = 0;
  if (fc->duration != AV_NOPTS_VALUE) d = fc->duration / (double)AV_TIME_BASE;
  if (d <= 0) {
    AVStream *s = fc->streams[V.idx >= 0 ? V.idx : A.idx];
    if (s->duration != AV_NOPTS_VALUE) d = s->duration * av_q2d(s->time_base);
  }
  return d;
}
// Süresi yazmayan dosya (yarıda kalmış kayıt): paketleri sona kadar okuyup süreyi bul.
// En çok ms kadar sürer; yetişmezse okunan kısımdan kestirir. Dizin de bu sırada dolar.
E double ff_scan(double ms) {
  double until = emscripten_get_now() + ms, last = 0;
  AVPacket *p = av_packet_alloc();
  int r;
  while ((r = av_read_frame(fc, p)) >= 0) {
    int64_t ts = p->pts != AV_NOPTS_VALUE ? p->pts : p->dts;
    if (ts != AV_NOPTS_VALUE) {
      double t = (ts + p->duration) * av_q2d(fc->streams[p->stream_index]->time_base) - start_s;
      if (t > last) last = t;
    }
    av_packet_unref(p);
    if (emscripten_get_now() > until) break;
  }
  av_packet_free(&p);
  if (r >= 0 && avio_tell(fc->pb) > 0) last *= js_size() / avio_tell(fc->pb);
  if (last > 0) fc->duration = (int64_t)(last * AV_TIME_BASE);
  return last;
}
E int ff_width(void) { return V.dec->width; }
E int ff_height(void) { return V.dec->height; }
E double ff_sar(void) {
  AVRational r = av_guess_sample_aspect_ratio(fc, fc->streams[V.idx], NULL);
  return r.num > 0 && r.den > 0 ? av_q2d(r) : 1;
}
E int ff_rotation(void) { return rot; }
E int ff_has_audio(void) { return A.idx >= 0; }
// Dosyada ses var mı (çözülemese bile)?
E int ff_audio_streams(void) {
  int n = 0;
  for (unsigned i = 0; i < fc->nb_streams; i++) n += fc->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO;
  return n;
}
E const char *ff_info(void) {
  static char s[160];
  snprintf(s, sizeof s, "%s %s %s", fc->iformat->name, V.idx >= 0 ? avcodec_get_name(fc->streams[V.idx]->codecpar->codec_id) : "-",
    A.idx >= 0 ? avcodec_get_name(fc->streams[A.idx]->codecpar->codec_id) : "sessiz");
  return s;
}

// Dosyadan bir paket oku ve izinin sırasına koy. 0: okundu, eksi: bitti/hata.
static int pump(void) {
  if (demux_eof) return AVERROR_EOF;
  AVPacket *p = av_packet_alloc();
  int r = 0;
  for (int bad = 0;;) {
    r = av_read_frame(fc, p);
    // Bozuk bir yer: birkaç kez atla, okunamıyorsa bitmiş say.
    if (r >= 0 || r == AVERROR_EOF || r == AVERROR(EIO) || ++bad > 50) break;
  }
  if (r < 0) { av_packet_free(&p); demux_eof = 1; V.eof = A.eof = 1; return r; }
  Track *t = p->stream_index == V.idx ? &V : p->stream_index == A.idx ? &A : NULL;
  if (!t || t->bytes > QUEUE_MAX) { av_packet_free(&p); return 0; }
  Node *n = av_mallocz(sizeof *n);
  n->pkt = p;
  if (t->tail) t->tail->next = n; else t->head = n;
  t->tail = n;
  t->bytes += p->size;
  return 0;
}

// İzin sıradaki karesini çöz. 1: kare hazır, 0: iz bitti.
static int next_frame(Track *t) {
  for (;;) {
    int r = avcodec_receive_frame(t->dec, t->frame);
    if (r >= 0) return 1;
    if (r == AVERROR_EOF || t->drained) return 0;
    while (!t->head && !t->eof) pump();
    if (!t->head) { avcodec_send_packet(t->dec, NULL); t->drained = 1; continue; }
    Node *n = t->head;
    t->head = n->next;
    if (!t->head) t->tail = NULL;
    t->bytes -= n->pkt->size;
    avcodec_send_packet(t->dec, n->pkt); // bozuk paket atlanır
    av_packet_free(&n->pkt);
    av_free(n);
  }
}

static double frame_time(Track *t, double dur) {
  int64_t ts = t->frame->best_effort_timestamp;
  double s = ts != AV_NOPTS_VALUE ? ts * av_q2d(fc->streams[t->idx]->time_base) - start_s : t->next >= 0 ? t->next : 0;
  t->next = s + dur;
  return s;
}

// Sıradaki görüntü karesi (yuv420p). 1: hazır, 0: bitti, eksi: hata.
E int ff_video(void) {
  for (;;) {
    if (!next_frame(&V)) return 0;
    AVFrame *f = V.frame;
    double fr = av_q2d(av_guess_frame_rate(fc, fc->streams[V.idx], f));
    double dur = f->duration > 0 ? f->duration * av_q2d(fc->streams[V.idx]->time_base) : fr > 0 ? 1 / fr : 0.04;
    v_pts = frame_time(&V, dur);
    // Hedeften önceki kareler atılır; dosyanın son karesi hedefin gerisindeyse o gösterilir.
    if (skip_to >= 0 && v_pts + dur <= skip_to + 0.001 && !(V.eof && !V.head)) { av_frame_unref(f); continue; }
    if (f->width <= 0 || f->height <= 0) { av_frame_unref(f); continue; }
    int w = f->width & ~1, h = f->height & ~1;
    if (w < 2 || h < 2) { av_frame_unref(f); continue; }
    if (!out || out->width != w || out->height != h) {
      av_frame_free(&out);
      out = av_frame_alloc();
      out->format = AV_PIX_FMT_YUV420P; out->width = w; out->height = h;
      int r = av_image_alloc(out->data, out->linesize, w, h, AV_PIX_FMT_YUV420P, 16);
      if (r < 0) { out->width = 0; return r; }
    }
    v_w = w; v_h = h;
    if (f->format == AV_PIX_FMT_YUV420P || f->format == AV_PIX_FMT_YUVJ420P) {
      av_image_copy2(out->data, out->linesize, f->data, f->linesize, AV_PIX_FMT_YUV420P, w, h);
    } else {
      sws = sws_getCachedContext(sws, f->width, f->height, f->format, w, h, AV_PIX_FMT_YUV420P, SWS_FAST_BILINEAR, NULL, NULL, NULL);
      if (!sws) { av_frame_unref(f); return AVERROR(EINVAL); }
      const AVPixFmtDescriptor *d = av_pix_fmt_desc_get(f->format);
      int full = f->color_range == AVCOL_RANGE_JPEG;
      if (!(d->flags & AV_PIX_FMT_FLAG_RGB)) { // aralık ve matris olduğu gibi kalsın, tarayıcı çevirir
        const int *cf = sws_getCoefficients(SWS_CS_DEFAULT);
        sws_setColorspaceDetails(sws, cf, full, cf, full, 0, 1 << 16, 1 << 16);
      }
      sws_scale(sws, (const uint8_t *const *)f->data, f->linesize, 0, f->height, out->data, out->linesize);
    }
    const AVPixFmtDescriptor *d = av_pix_fmt_desc_get(f->format);
    int rgb = d && (d->flags & AV_PIX_FMT_FLAG_RGB);
    out->color_range = !rgb && (f->color_range == AVCOL_RANGE_JPEG || f->format == AV_PIX_FMT_YUVJ420P) ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG;
    out->colorspace = rgb ? AVCOL_SPC_SMPTE170M : f->colorspace;
    av_frame_unref(f);
    return 1;
  }
}
E double ff_vpts(void) { return v_pts; }
E int ff_vw(void) { return v_w; }
E int ff_vh(void) { return v_h; }
E int ff_vplane(int i) { return (int)out->data[i]; }
E int ff_vstride(int i) { return out->linesize[i]; }
E int ff_vfull(void) { return out->color_range == AVCOL_RANGE_JPEG; }
E int ff_vmatrix(void) { return out->colorspace; }

// Yetişemiyorsa referans olmayan kareleri atla (0: hepsi, 1: süzgeçsiz, 2: referanssızları atla).
E void ff_hurry(int lvl) {
  V.dec->skip_loop_filter = lvl >= 1 ? AVDISCARD_NONREF : AVDISCARD_DEFAULT;
  V.dec->skip_frame = lvl >= 2 ? AVDISCARD_NONREF : AVDISCARD_DEFAULT;
}

// Sıradaki ses parçası: 48 kHz, 2 kanal, ayrı düzlemlerde float. Örnek sayısı, 0: bitti.
E int ff_audio(void) {
  if (A.idx < 0) return 0;
  for (;;) {
    if (!next_frame(&A)) return 0;
    AVFrame *f = A.frame;
    if (f->sample_rate <= 0 || f->nb_samples <= 0) { av_frame_unref(f); continue; }
    double dur = f->nb_samples / (double)f->sample_rate;
    a_pts = frame_time(&A, dur);
    if (skip_to >= 0 && a_pts + dur <= skip_to) { av_frame_unref(f); continue; }
    if (f->ch_layout.order == AV_CHANNEL_ORDER_UNSPEC) av_channel_layout_default(&f->ch_layout, f->ch_layout.nb_channels);
    if (!swr || swr_rate != f->sample_rate || swr_fmt != f->format || av_channel_layout_compare(&swr_layout, &f->ch_layout)) {
      AVChannelLayout st = AV_CHANNEL_LAYOUT_STEREO;
      swr_free(&swr);
      if (swr_alloc_set_opts2(&swr, &st, AV_SAMPLE_FMT_FLTP, AUDIO_RATE, &f->ch_layout, f->format, f->sample_rate, 0, NULL) < 0
        || swr_init(swr) < 0) { swr_free(&swr); av_frame_unref(f); continue; }
      swr_rate = f->sample_rate; swr_fmt = f->format;
      av_channel_layout_uninit(&swr_layout);
      av_channel_layout_copy(&swr_layout, &f->ch_layout);
    }
    double lag = swr_get_delay(swr, 1000000) / 1e6;
    int cap = swr_get_out_samples(swr, f->nb_samples);
    if (cap > abuf_cap) { av_free(abuf); abuf = av_malloc(cap * 2 * sizeof(float)); abuf_cap = cap; }
    uint8_t *o[2] = { (uint8_t *)abuf, (uint8_t *)(abuf + abuf_cap) };
    a_n = swr_convert(swr, o, abuf_cap, (const uint8_t **)f->extended_data, f->nb_samples);
    a_pts -= lag;
    av_frame_unref(f);
    if (a_n > 0) return a_n;
  }
}
E double ff_apts(void) { return a_pts; }
E int ff_abuf(int ch) { return (int)(abuf + ch * abuf_cap); }

static void flush_all(void) {
  qflush(&V); qflush(&A);
  if (V.idx >= 0) avcodec_flush_buffers(V.dec);
  if (A.idx >= 0) avcodec_flush_buffers(A.dec);
  if (swr) swr_free(&swr);
  demux_eof = 0;
}

// Kapsayıcıyı to saniyesine (ya da biraz gerisine) götür.
static void seek_to(double to, double dur) {
  int64_t ts = (int64_t)((to + start_s) * AV_TIME_BASE);
  fc->pb->error = 0; fc->pb->eof_reached = 0;
  int r = avformat_seek_file(fc, -1, INT64_MIN, ts, ts, 0);
  if (r < 0) r = av_seek_frame(fc, -1, ts, AVSEEK_FLAG_BACKWARD);
  if (r < 0 && dur > 0 && js_size() > 0) // zamanla sarılamıyor: bayta göre kestir
    r = av_seek_frame(fc, -1, (int64_t)(js_size() * (to / dur)), AVSEEK_FLAG_BYTE);
  if (r < 0) r = av_seek_frame(fc, -1, 0, AVSEEK_FLAG_BYTE);
  if (r < 0) { avio_seek(fc->pb, 0, SEEK_SET); avformat_flush(fc); }
}

// t saniyesine sar: sonraki ff_video / ff_audio hedeften başlar.
E int ff_seek(double t) {
  double dur = ff_duration();
  // Bazı kapsayıcılarda (MPEG-PS/TS, dizinsiz AVI) dizin anahtar kareyi göstermez ya da
  // hedefin ilerisine düşer: ilk kare hedeften ileriyse daha geriden yeniden denenir.
  Track *t0 = V.idx >= 0 ? &V : &A;
  double back[] = { 0, 2, 6, 15, 40, 1e9 };
  for (int i = 0; i < 6; i++) {
    double to = t - back[i];
    if (to < 0) to = 0;
    seek_to(to, dur);
    flush_all();
    if (to <= 0) break;
    // İlk çözülebilen karenin zamanına bak.
    skip_to = -1;
    if (!next_frame(t0)) continue;
    int64_t bt = t0->frame->best_effort_timestamp;
    double first = bt != AV_NOPTS_VALUE ? bt * av_q2d(fc->streams[t0->idx]->time_base) - start_s : -1;
    av_frame_unref(t0->frame);
    if (first >= 0 && first <= t + 0.05) {
      // Aynı yere yeniden sar: bakılan kare de sırada olsun.
      seek_to(to, dur);
      flush_all();
      break;
    }
  }
  skip_to = t;
  return 0;
}
