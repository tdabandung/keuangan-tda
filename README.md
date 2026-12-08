# Laporan Keuangan TDA Bandung — `bendahara.tdabandung.org`

Dashboard keuangan pengurus TDA Bandung. Data dibaca langsung dari Google Sheet **LAPORAN KEUANGAN** (sheet **ARUS KAS**), jadi angka selalu sama dengan spreadsheet. Input transaksi tetap dilakukan di spreadsheet; web ini **hanya membaca**.

- Login dengan akun Google. Hanya email di daftar `ALLOWED_EMAILS` yang bisa masuk.
- Tab: Ringkasan, Per Divisi, Per Kegiatan, Transaksi. Filter bulan/divisi/kegiatan/rekening. Unduh Excel, CSV, PDF.
- Bisa di-install di HP/laptop (PWA) dengan ikon logo TDA.
- Tanpa dependensi npm — cukup Node.js 18+ (sudah termasuk di `Dockerfile`).

---

## Langkah pemasangan (±30 menit)

### 1. Google Cloud — kunci untuk membaca spreadsheet
1. Buka <https://console.cloud.google.com/> → buat project baru, misalnya `keuangan-tda`.
2. **APIs & Services → Library** → cari **Google Sheets API** → **Enable**.
3. **IAM & Admin → Service Accounts → Create service account**, nama misalnya `pembaca-keuangan`. Tidak perlu memberi role.
4. Buka service account itu → tab **Keys → Add key → Create new key → JSON**. File JSON akan terunduh. **Simpan baik-baik, jangan diunggah ke GitHub.**
5. Salin alamat email service account (bentuknya `...@...iam.gserviceaccount.com`).
6. Minta bendahara membuka spreadsheet **LAPORAN KEUANGAN → Bagikan** → tambahkan email service account tadi sebagai **Pelihat (Viewer)**.

### 2. Google Cloud — Login dengan Google
1. **APIs & Services → OAuth consent screen**: User type **External**, isi nama aplikasi `Laporan Keuangan TDA Bandung`, email dukungan, lalu simpan. Scope cukup bawaan (`email`, `profile`, `openid`). Klik **Publish app** agar bisa dipakai semua email pengurus.
2. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**
   - Authorized JavaScript origins: `https://bendahara.tdabandung.org`
   - Authorized redirect URIs: `https://bendahara.tdabandung.org/auth/callback`
3. Catat **Client ID** dan **Client secret**.

### 3. GitHub
Unggah seluruh isi folder ini ke repo **tdabandung/keuangan-tda** (boleh private). Pastikan file JSON kunci service account **tidak** ikut diunggah.

### 4. Coolify
1. **+ New Resource → Application** → pilih repo `tdabandung/keuangan-tda` (lewat GitHub App atau Deploy Key), branch `main`.
2. **Build Pack: Dockerfile**. Port aplikasi: **3000**.
3. **Domains**: `https://bendahara.tdabandung.org` (Coolify otomatis membuat sertifikat HTTPS; DNS harus sudah mengarah ke server Coolify).
4. **Environment Variables** — isi sesuai `.env.example`:

| Nama | Isi |
|---|---|
| `BASE_URL` | `https://bendahara.tdabandung.org` |
| `SHEET_ID` | `1q1R87dt6SLhhf1-f5axJOmZc3d82V4-5JtMfIYVnxfM` |
| `SHEET_RANGE` | `'ARUS KAS'!A1:J` |
| `GOOGLE_SERVICE_ACCOUNT` | seluruh isi file JSON kunci service account (tempel apa adanya) |
| `GOOGLE_CLIENT_ID` | Client ID dari langkah 2 |
| `GOOGLE_CLIENT_SECRET` | Client secret dari langkah 2 |
| `ALLOWED_EMAILS` | email pengurus, dipisah koma |
| `SESSION_SECRET` | teks acak panjang, buat dengan `openssl rand -hex 32` |

   Tandai `GOOGLE_SERVICE_ACCOUNT`, `GOOGLE_CLIENT_SECRET`, dan `SESSION_SECRET` sebagai rahasia (jangan "Build Variable").
5. **Deploy**. Health check: `https://bendahara.tdabandung.org/healthz` harus menampilkan `ok`.
6. Aktifkan **Auto Deploy** agar setiap perubahan di GitHub langsung tayang.

### 5. Cek
- Buka `https://bendahara.tdabandung.org` → **Masuk dengan Google** dengan email yang terdaftar → dashboard tampil.
- Login dengan email yang tidak terdaftar → muncul pesan "belum terdaftar sebagai pengurus".
- Bandingkan **Saldo kas saat ini** dengan sel `B5` di sheet DASHBOARD spreadsheet — harus sama.

---

## Pemeliharaan
- **Tambah/hapus pengurus:** ubah `ALLOWED_EMAILS` di Coolify lalu **Restart**. Email yang dihapus langsung tidak bisa masuk lagi.
- **Data tidak muncul / "Gagal membaca spreadsheet":** pastikan email service account masih dibagikan sebagai Pelihat di spreadsheet dan nama sheet masih `ARUS KAS`.
- **Data terlambat:** data disimpan sementara 60 detik (`CACHE_SECONDS`); tombol **Muat ulang** mengambil data terbaru.
- **Kolom ARUS KAS** yang dibaca: A Tanggal · B Bulan · C Kategori · D Kegiatan · E Uraian · F Divisi · G Sumber Dana · H Rekening · I Pemasukan · J Pengeluaran. Jangan mengubah urutan kolom.
- Baris dengan kegiatan `TRANSFER ANTAR REKENING` tidak dihitung sebagai pemasukan/pengeluaran (hanya memindahkan saldo antar rekening).

## Uji coba di komputer sendiri
```bash
npm run dev      # memakai contoh-data.json (data contoh), tanpa login
# buka http://localhost:3000
```

## Struktur
```
server.js               server Node (login Google, baca Sheets, file statis)
public/app.html         dashboard
public/login.html       halaman masuk
public/manifest.webmanifest, public/sw.js, public/img/   PWA + logo
Dockerfile              untuk Coolify
.env.example            daftar pengaturan
contoh-data.json        data contoh untuk uji coba lokal (bukan data asli)
```
