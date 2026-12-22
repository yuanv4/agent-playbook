"""Offline checks for explicit UE4.27 DeviceProfiles INI layers and device inputs."""

import re


ANDROID_RULES = "/Script/AndroidDeviceProfileSelector.AndroidDeviceProfileMatchingRules"
_RULE = re.compile(r'\(\s*Profile\s*=\s*"([^"]+)"\s*,\s*Match\s*=\s*\((.+)\)\s*\)')
_ITEM = re.compile(
    r'\s*\(\s*SourceType\s*=\s*(\w+)\s*,\s*CompareType\s*=\s*(\w+)'
    r'\s*,\s*MatchString\s*=\s*"((?:\\.|[^"\\])*)"\s*\)\s*'
)
_NUMBER = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)')


def read_sections(*paths):
    sections = {}
    for path in paths:
        entries = None
        for raw in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if line.startswith("[") and line.endswith("]"):
                entries = sections.setdefault(line[1:-1].casefold(), [])
            elif entries is not None and not line.startswith(";") and "=" in line:
                key, value = (part.strip() for part in line.split("=", 1))
                if value.startswith('"') and value.endswith('"'):
                    value = value[1:-1]
                entries.append((key, value))
    return sections


def merge_entries(entries, key=None):
    """Apply plain, +, ., - and ! operations. Array-of-struct keys are unsupported."""
    merged = []
    for name, value in entries:
        op = name[:1] if name[:1] in ("+", ".", "-", "!", "@", "*") else ""
        name = name[1:] if op else name
        if key is not None and name.casefold() != key.casefold():
            continue
        pair = (name, value)
        same_name = [i for i, (existing, _) in enumerate(merged)
                     if existing.casefold() == name.casefold()]
        same_value = [i for i in same_name if merged[i][1] == value]
        if op == "." or (op == "+" and not same_value):
            merged.append(pair)
        elif op == "-" and same_value:
            merged.pop(same_value[-1])
        elif op == "!":
            for i in reversed(same_name):
                merged.pop(i)
        elif not op:
            if same_name:
                merged[same_name[-1]] = pair
            else:
                merged.append(pair)
        elif op in ("@", "*"):
            raise ValueError(f"Unsupported keyed struct array: {name}")
    return merged


def merge_array(entries, key):
    return [value for _, value in merge_entries(entries, key)]


def select_android(rules, gpu, version, vulkan, *, gl_version="", fallback="Android_Default"):
    sources = {"SRC_GpuFamily": gpu, "SRC_AndroidVersion": str(version),
               "SRC_VulkanAvailable": str(vulkan).lower(), "SRC_GlVersion": gl_version}
    for rule in rules:
        parsed = _RULE.fullmatch(rule)
        if parsed is None:
            raise ValueError(f"Invalid Android profile rule: {rule}")
        profile, items = parsed.groups()
        matches = list(_ITEM.finditer(items))
        if not matches or ",".join(match.group(0) for match in matches) != items:
            raise ValueError(f"Invalid match items in Android profile {profile}: {items}")
        previous = ""
        for item in matches:
            source, compare, value = item.groups()
            value = re.sub(r'\\([\\"])', r'\1', value)
            if source != "SRC_PreviousRegexMatch" and source not in sources:
                raise ValueError(f"Unsupported Android match source: {source}")
            actual = previous if source == "SRC_PreviousRegexMatch" else sources[source]
            if compare == "CMP_Regex":
                match = re.search(value, actual)
                if not match:
                    break
                previous = (match.group(1) or "") if match.re.groups else ""
            elif compare == "CMP_Equal":
                if actual.casefold() != value.casefold():
                    break
            elif compare == "CMP_GreaterEqual":
                if _NUMBER.fullmatch(actual) and _NUMBER.fullmatch(value):
                    actual, value = float(actual), float(value)
                else:
                    actual, value = actual.casefold(), value.casefold()
                if actual < value:
                    break
            else:
                raise ValueError(f"Unsupported Android comparison: {compare}")
        else:
            return profile
    return fallback


def select_ios(mappings, identifier):
    return next((profile for pattern, profile in mappings if re.search(pattern, identifier)), "IOS")


def inherited(profile, sections):
    chain = []
    seen = set()
    cvars = {}
    while profile:
        name = profile.casefold()
        if name in seen:
            raise ValueError(f"Profile cycle: {chain} -> {profile}")
        seen.add(name)
        chain.append(profile)
        entries = sections.get(name + " deviceprofile")
        if entries is None:
            raise ValueError(f"Missing profile: {profile}")
        local = dict(value.split("=", 1) for value in merge_array(entries, "CVars"))
        for key, value in local.items():
            cvars.setdefault(key, value)
        profile = next(iter(merge_array(entries, "BaseProfileName")), "")
    return chain, cvars
