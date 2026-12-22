# MotionSmith PS

Photoshop'taki seçimi veya tuvali yerel ComfyUI'a gönderir, sonucu maskeli yeni katman olarak geri koyar.

## Gerekenler

- Windows, Photoshop 25.10 veya üstü
- ComfyUI ve aşağıdaki modellerden en az bir grup. Eksik model, panelde ilgili workflow'un yanında yazar.

| Workflow | `models` altındaki dosyalar |
|---|---|
| Klein 9B | `diffusion_models/flux-2-klein-9b-fp8.safetensors`, `text_encoders/qwen_3_8b_fp8mixed.safetensors`, `vae/flux2-vae.safetensors` |
| SDXL | `checkpoints/SDXL/realvisxlV50_v50LightningBakedvae_full_fp16.safetensors` |
| SDXL · ControlNet | SDXL dosyası ve `controlnet/SDXL/controlnet-union-sdxl-1.0_promax.safetensors`. Ayrıca [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) düğüm paketi; derinlik ve çizgi modellerini ilk kullanımda kendisi indirir |

## 1. Paketleri üretmek

Hazır `.ccx` ve `.zip` dosyaları varsa bu adımı atlayın. Proje klasöründe:

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-packages.ps1
```

Dosyalar `dist` klasörüne yazılır.

## 2. ComfyUI paketi

1. `motionsmith_ps-<sürüm>.zip` dosyasını `ComfyUI\custom_nodes` içine açın. Sonuç `custom_nodes\motionsmith_ps\__init__.py` olmalı.
2. Gereken Python paketini kurun. Taşınabilir ComfyUI'da, `python_embeded` klasörünün bulunduğu yerde:

   ```powershell
   .\python_embeded\python.exe -m pip install -r ComfyUI\custom_nodes\motionsmith_ps\requirements.txt
   ```

3. ComfyUI'ı yeniden başlatın. `http://127.0.0.1:8188/motionsmith/ps/health` adresi sürümü göstermeli.

## 3. Photoshop eklentisi

**Creative Cloud varsa:** `MotionSmith-PS-<sürüm>.ccx` dosyasına çift tıklayın.

**Creative Cloud yoksa:** Photoshop'u kapatıp proje klasöründe şunu çalıştırın. Klasör yerinde kalmalı, eklenti oradan yüklenir.

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-plugin.ps1
```

Kaldırmak için sonuna `-Remove` ekleyin.

Photoshop'u açın: **Plugins > MotionSmith PS**. Üstteki nokta yeşilse bağlantı kurulmuştur. ComfyUI başka adresteyse panelin altındaki **Ayarlar** bölümünden değiştirin.

## Güncellemek

ComfyUI paketi ile eklentinin sürümü aynı olmalı. Farklıysa panel uyarır ve iki sürümü de yazar.

1. ComfyUI'ı kapatın, `custom_nodes\motionsmith_ps` klasörünü silip yeni `.zip`'i aynı yere açın. Bu klasöre kendi workflow dosyalarınızı koyduysanız önce onları yedekleyin.
2. Yeni `.ccx` dosyasına çift tıklayın. Creative Cloud yoksa Photoshop'u kapatıp `tools\install-plugin.ps1` betiğini yeniden çalıştırın.
3. ComfyUI'ı ve Photoshop'u yeniden açın.

## Genişletme, referans ve ControlNet

- **Genişlet:** Mod olarak seçin ve her kenara kaç piksel ekleneceğini yazın. Tuval, sonuç gelince büyür; geri alınca eski boyuta döner.
- **Referans görsel** (Klein): Referans olacak katmanı seçip **Aktif katmandan al**'a basın. Prompt'ta görselden söz edin: txt2img'de "image 1", diğer modlarda "image 2".
- **ControlNet** (SDXL): Üretim, dökümanın derinliğini, kenarlarını veya çizgilerini izler. txt2img'de de tuvaldeki görüntü kullanılır.

## Yeni model eklemek

`motionsmith_ps\workflows` içine iki dosya bırakın: ComfyUI'dan alınan API JSON'u (`ad.api.json`) ve onu panele bağlayan `ad.ms.json`. Örnek: `sdxl_realvis_lightning`. Kod değişikliği veya yeniden başlatma gerekmez, Photoshop'u yeniden açmak yeterlidir.
