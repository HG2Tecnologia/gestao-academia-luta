package br.com.hg2tecnologia.senseimanager

import io.flutter.embedding.android.FlutterFragmentActivity

// FlutterFragmentActivity (não FlutterActivity) é exigência do plugin
// local_auth no Android: o prompt nativo de biometria/digital precisa de uma
// FragmentActivity por baixo.
class MainActivity : FlutterFragmentActivity()
