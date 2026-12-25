# LinguaMeet

Gerçek zamanlı, tarayıcı tabanlı grup görüşmesi ve katılımcı başına dil seçilebilen altyazı uygulaması.

## Çalıştırma

1. Node.js 18 veya üstünü yükleyin.
2. Proje klasöründe `npm install` ve ardından `npm start` çalıştırın.
3. `http://localhost:3000` adresini Chrome veya Edge'de açın.
4. Yeni oda için **Yeni oda oluştur** seçeneğini kullanın ve kodu/davet linkini paylaşın. Diğer katılımcılar **Kodla odaya katıl** seçeneğine basıp bu kodu yazabilir; davet linki kodu otomatik doldurur.
5. Konuşacağınız dili seçin, görüşmeye katılın ve **Altyazı algıla** düğmesine basın. Her katılımcı kendi hedef dilini seçebilir; katıldıktan sonra üstteki **Davet et** düğmesiyle odayı tekrar paylaşabilirsiniz.

Görüşme sırasında **Görünüm** ayarlarından 480p, 720p HD veya 1080p seçebilir; kamera efektini, kendi görüntünüzün boyutunu ve katılımcı pencereleri arasındaki konumunu ayarlayabilirsiniz. Pencereyi sürükleyerek veya klavyedeki ok tuşlarıyla da taşıyabilirsiniz. Kalite, kamera ve ağ kapasitesine bağlı olarak en iyi kullanılabilir çözünürlüğe ayarlanır.

## Ücretsiz HTTPS dağıtımı

GitHub Pages Node.js/Socket.IO sunucusunu çalıştırmadığı için bu uygulama doğrudan GitHub Pages'te barındırılamaz. Depodaki `render.yaml`, Render ücretsiz web servisi dağıtımını tanımlar:

1. Projeyi GitHub'da bir depoya gönderin.
2. Render'da **New > Blueprint** seçip depoyu bağlayın; `render.yaml` içindeki servisi ücretsiz planda oluşturun.
3. Servis açıldığında Render'ın atadığı HTTPS adresini katılımcılarla paylaşın. Önerilen servis adı `linguameet-live`; `linguameet-live.onrender.com` adresi yalnızca Render bu adı kullanılabilir bulursa atanır.

Render ücretsiz servisleri boşta kalınca uykuya geçebilir ve ilk istek gecikebilir. GitHub deposu herkese açık olsa bile Render'da ayrıca hesabınızı bağlamanız gerekir. Ücretsiz `.onrender.com` alt alan adı kullanılır; özel `.dev` gibi alan adları ayrıca satın alınır.

## Gerçek zamanlı bileşenler

- Ses ve video, Socket.IO sinyalleşmesiyle kurulan WebRTC eşler arası bağlantılarından aktarılır.
- Mikrofon sesi yankı giderme, gürültü bastırma ve otomatik kazanç denetimi istekleriyle alınır; Web Audio API ile 16 kHz PCM'e dönüştürülüp Deepgram'ın canlı konuşma tanıma WebSocket'ine iletilir. Bu, tarayıcı `SpeechRecognition` servisine bağımlı değildir.
- Ara tanıma metni canlı taslak olarak gösterilir; kesinleşen cümleler konuşma listesine eklenir. Kaynak ve hedef dili aynı olan katılımcılar için harici çeviri çağrısı yapılmaz.
- Tanınan son konuşma parçaları Socket.IO üzerinden odaya iletilir ve her katılımcının hedef diline ayrı çevrilir. Kamera efektleri Canvas video akışı olarak WebRTC katılımcılarına gönderilir.
- Çeviri sunucuda yapılır; DeepL API Free, Google Cloud Translation veya LibreTranslate uyumlu bir servis kullanılabilir. Sağlayıcı anahtarı tarayıcıya verilmez. Çeviri servisi erişilemiyorsa özgün altyazı yine görünür; çeviri alanında hata durumu belirtilir.

## DeepL API Free (Google Cloud faturalandırması olmadan)

1. [DeepL API planları](https://www.deepl.com/pro-api#api-pricing) sayfasında **API Free** planını seçerek API hesabı oluşturun. Normal DeepL Translator hesabından ayrı bir API hesabı gerekebilir.
2. DeepL hesabınızın [API Keys](https://www.deepl.com/your-account/keys) sayfasından API anahtarını alın. Anahtarı sohbete, istemci koduna veya GitHub'a koymayın.
3. Render servisinizde **Environment** bölümüne `DEEPL_AUTH_KEY` değişkenini ekleyip yeniden dağıtın. Uygulama Free API uç noktasını (`api-free.deepl.com`) kullanır.
4. Planın güncel ücretsiz kullanım sınırını ve veri işleme koşullarını DeepL hesabınızdan/dokümantasyonundan kontrol edin. Konuşma metinleri üçüncü taraf çeviri sağlayıcısına gönderilir; hassas görüşmelerde bu sağlayıcıya veri göndermeyin.

`DEEPL_AUTH_KEY` varsa uygulama önce DeepL'i kullanır. Yoksa sırayla Google Cloud Translation, ardından yapılandırılmış LibreTranslate uyumlu servis denenir. DeepL'in Ukraynaca ve Türkçe desteği, metin çeviri API'sinde kullanılabilir.

## Google Translate API anahtarı

1. [Google Cloud Console](https://console.cloud.google.com/projectselector2/home/dashboard) üzerinden bir proje oluşturun veya mevcut projeyi seçin.
2. Projede faturalandırmayı etkinleştirin; Cloud Translation kullanımı ücretlidir. Güncel ücretleri [Google Cloud Translation fiyatlandırma sayfasından](https://cloud.google.com/translate/pricing) kontrol edin.
3. [Cloud Translation API](https://console.cloud.google.com/marketplace/product/google/translate.googleapis.com) sayfasında API'yi etkinleştirin.
4. [API kimlik bilgileri](https://console.cloud.google.com/apis/credentials) sayfasından **Create credentials > API key** seçeneğiyle anahtar oluşturun. Anahtar kısıtlamalarında API'yi **Cloud Translation API** ile sınırlandırın.
5. Render servisinizde **Environment** bölümüne `GOOGLE_TRANSLATE_API_KEY` değişkenini ekleyin ve servisi yeniden dağıtın. Anahtarı sohbete, istemci koduna veya GitHub'a koymayın.

Google Cloud API kurulumu için [resmî başlangıç yönergeleri](https://cloud.google.com/translate/docs/setup) ve [API key güvenlik yönergeleri](https://cloud.google.com/docs/authentication/api-keys) kullanılabilir.

## İsteğe bağlı yapılandırma

Ortam değişkenleri:

- `GOOGLE_TRANSLATE_API_KEY`: Google Cloud Translation API anahtarı. Render'da sunucu ortam değişkeni olarak saklayın.
- `DEEPL_AUTH_KEY`: DeepL API Free anahtarı. Ayarlandığında çeviri için öncelikli olarak kullanılır.
- `PORT`: HTTP portu (varsayılan `3000`)
- `DEEPGRAM_API_KEY`: Deepgram canlı konuşma tanıma API anahtarı. Render'da **Environment** bölümüne ekleyin; anahtarı istemci koduna veya GitHub'a koymayın.
- `TRANSLATE_URL`: Google anahtarı ayarlanmamışsa kullanılabilecek LibreTranslate uyumlu servis taban URL'si.
- `TRANSLATE_API_KEY`: Alternatif LibreTranslate servisi anahtarı (gerekliyse).
- `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`: Farklı ağlarda WebRTC bağlantı oranını artırmak için TURN sunucusu. Birden fazla TURN URL'sini virgülle ayırın.

Örnek PowerShell başlatma:

```powershell
$env:DEEPL_AUTH_KEY = "DeepL API anahtarınız"
$env:GOOGLE_TRANSLATE_API_KEY = "Google Cloud API anahtarınız"
$env:DEEPGRAM_API_KEY = "Deepgram API anahtarınız"
npm start
```

HTTPS veya localhost dışında mikrofon/kamera erişimi tarayıcı tarafından engellenebilir. STUN tek başına her ağda bağlantı garantilemez; üretim dağıtımında TURN, TLS, kimlik doğrulama ve sağlayıcı gizlilik koşullarının yapılandırılması gerekir. Görüşme kodu/linkine sahip herkes odaya katılabilir.
