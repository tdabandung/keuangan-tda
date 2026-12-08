# Laporan Keuangan TDA Bandung — `bendahara.tdabandung.org`

Dashboard keuangan pengurus TDA Bandung. Data dibaca langsung dari Google Sheet **LAPORAN KEUANGAN** (sheet **ARUS KAS**), jadi angka selalu sama dengan spreadsheet. Input transaksi tetap dilakukan di spreadsheet; web ini **hanya membaca**.

- Login dengan **kode PIN**:
  - **PIN admin** (`ADMIN_PIN` di Coolify): melihat laporan + menu **Kelola pengguna**.
  - **PIN pengguna** dibuat admin di menu Kelola pengguna: hanya bisa melihat laporan.
  - Salah PIN 5× dari satu perangkat = dikunci 15 menit (anti tebak PIN).
- Tab: Ringkasan, Per Divisi, Per Kegiatan, Transaksi. Filter bulan/divisi/kegiatan/rekening. Unduh Excel, CSV, PDF.
- Bisa di-install di HP/laptop (PWA) dengan ikon logo TDA.
- Tanpa dependensi npm — cukup Node.js 18+ (sudah termasuk di `Dockerfile`).

---

## Langkah pemasangan (±20 menit)

### 1. Google Cloud — kunci untuk membaca spreadsheet
1. Buka <https://console.cloud.google.com/> → buat project baru, misalnya `keuangan-tda`.
2. **APIs & Services → Library** → cari **Google Sheets API** → **Enable**.
3. **IAM & Admin → Service Accounts → Create service account**, nama misalnya `pembaca-keuangan`. Tidak perlu memberi role.
4. Buka service account itu → tab **Keys → Add key → Create new key → JSON**. File JSON akan terunduh. **Simpan baik-baik, jangan diunggah ke GitHub.**
5. Salin alamat email service account (bentuknya `...@...iam.gserviceaccount.com`).
6. Minta bendahara membuka spreadsheet **LAPORAN KEUANGAN → Bagikan** → tambahkan email service account tadi sebagai **Pelihat (Viewer)**.

### 2. GitHub
Unggah seluruh isi folder ini ke repo **tdabandung/keuangan-tda** (boleh private). Pastikan file JSON kunci service account **tidak** ikut diunggah.

### 3. Coolify
1. **+ New Resource → Application** → pilih repo `tdabandung/keuangan-tda` (lewat GitHub App atau Deploy Key), branch `main`.
2. **Build Pack: Dockerfile**. Port aplikasi: **3000**.
3. **Domains**: `https://bendahara.tdabandung.org` (Coolify otomatis membuat sertifikat HTTPS; DNS harus sudah mengarah ke server Coolify).
4. **Environment Variables** — isi sesuai `.env.example`:

| Nama | Isi |
|---|---|
| `BASE_URL` | `https://bendahara.tdabandung.org` |
| `SHEET_ID` | `1q1R87dt6SLhhf1-f5axJOmZc3d82V4-5JtMfIYVnxfM` |
| `GOOGLE_SERVICE_ACCOUNT` | seluruh isi file JSON kunci service account (tempel apa adanya) |
| `ADMIN_PIN` | PIN admin, 6–12 angka (jangan pakai tanggal lahir / 123456) |
| `SESSION_SECRET` | teks acak panjang, buat dengan `openssl rand -hex 32` |

   Tandai `GOOGLE_SERVICE_ACCOUNT`, `ADMIN_PIN`, dan `SESSION_SECRET` sebagai rahasia (jangan "Build Variable").
5. **Persistent Storage → + Add → Volume**: destination path `/app/data`. Ini tempat daftar PIN pengguna disimpan; tanpa ini, PIN pengguna hilang setiap deploy ulang.
6. **Deploy**. Health check: `https://bendahara.tdabandung.org/healthz` harus menampilkan `ok`.
7. Aktifkan **Auto Deploy** agar setiap perubahan di GitHub langsung tayang.

### 4. Cek
- Buka `https://bendahara.tdabandung.org` → masukkan **PIN admin** → dashboard tampil dengan tombol **Kelola pengguna**.
- Di Kelola pengguna, buat satu pengguna → login dengan PIN itu di jendela penyamaran → dashboard tampil **tanpa** tombol Kelola pengguna.
- PIN salah → muncul "PIN salah".
- Bandingkan **Saldo kas saat ini** dengan sel `B5` di sheet DASHBOARD spreadsheet — harus sama.

---

## Pemeliharaan
- **Tambah/hapus pengguna:** login sebagai admin → **Kelola pengguna**. Hapus atau **Reset PIN** = orang itu langsung keluar dari semua perangkat.
- **Ganti PIN admin:** ubah `ADMIN_PIN` di Coolify lalu **Restart**. Semua sesi admin lama otomatis keluar.
- **Cadangan daftar pengguna:** file `/app/data/users.json` di volume Coolify (PIN tersimpan sebagai hash, bukan angka aslinya).
- **Data tidak muncul / "Gagal membaca spreadsheet":** pastikan email service account masih dibagikan sebagai Pelihat di spreadsheet dan nama sheet masih `ARUS KAS`.
- **Data terlambat:** data disimpan sementara 60 detik (`CACHE_SECONDS`); tombol **Muat ulang** mengambil data terbaru.
- **Kolom ARUS KAS** yang dibaca: A Tanggal · B Bulan · C Kategori · D Kegiatan · E Uraian · F Divisi · G Sumber Dana · H Rekening · I Pemasukan · J Pengeluaran. Jangan mengubah urutan kolom.
- Baris dengan kegiatan `TRANSFER ANTAR REKENING` tidak dihitung sebagai pemasukan/pengeluaran (hanya memindahkan saldo antar rekening).

## Uji coba di komputer sendiri
```bash
npm run dev      # data contoh (contoh-data.json), PIN admin uji coba: 123456
# buka http://localhost:3000
```

## Struktur
```
server.js               server Node (login PIN, kelola pengguna, baca Sheets, file statis)
public/app.html         dashboard
public/login.html       halaman masuk (PIN)
public/admin.html       kelola pengguna (khusus admin)
public/manifest.webmanifest, public/sw.js, public/img/   PWA + logo
Dockerfile              untuk Coolify
.env.example            daftar pengaturan
contoh-data.json        data contoh untuk uji coba lokal (bukan data asli)
data/users.json         daftar pengguna (dibuat otomatis, tidak masuk Git)
```
