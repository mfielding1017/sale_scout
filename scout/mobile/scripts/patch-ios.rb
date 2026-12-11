# Adds Firebase config to the Xcode project and the Info.plist keys the stores require.
require 'xcodeproj'
dir = File.expand_path('../ios/App', __dir__)
project = Xcodeproj::Project.open(File.join(dir, 'App.xcodeproj'))
target = project.targets.find { |t| t.name == 'App' }
group = project.main_group.find_subpath('App', false)
plist_path = File.join(dir, 'App', 'GoogleService-Info.plist')
if File.exist?(plist_path) && !group.files.any? { |f| f.path == 'GoogleService-Info.plist' }
  ref = group.new_reference('GoogleService-Info.plist')
  target.resources_build_phase.add_file_reference(ref)
end
project.save

info_path = File.join(dir, 'App', 'Info.plist')
info = Xcodeproj::Plist.read_from_path(info_path)
info['NSCameraUsageDescription'] = 'Sale Scout uses the camera to scan product barcodes so it can compare prices.'
info['UIBackgroundModes'] = (info['UIBackgroundModes'] || []) | ['remote-notification']
info['ITSAppUsesNonExemptEncryption'] = false
if File.exist?(plist_path)
  reversed = Xcodeproj::Plist.read_from_path(plist_path)['REVERSED_CLIENT_ID']
  if reversed
    types = info['CFBundleURLTypes'] || []
    types << { 'CFBundleURLSchemes' => [reversed] } unless types.any? { |t| (t['CFBundleURLSchemes'] || []).include?(reversed) }
    info['CFBundleURLTypes'] = types
  else
    puts '::warning::GoogleService-Info.plist has no REVERSED_CLIENT_ID (turn on Google sign-in in Firebase, then re-run setup)'
  end
end
Xcodeproj::Plist.write_to_path(info, info_path)
puts 'iOS project patched'
