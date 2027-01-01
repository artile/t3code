# Keep Android WebView / Activity callbacks intact under R8
-keepattributes Signature,InnerClasses,EnclosingMethod
-keep class com.warmdevs.optimusdesk.MainActivity { *; }
