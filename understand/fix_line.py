import os

with open('understand/run_verification.py', 'r', encoding='utf-8') as f:
    text = f.read()

# Replace the single backslash replace with os.sep
text = text.replace("f.replace('\\', '/')", "f.replace(os.sep, '/').replace('\\\\', '/')")

with open('understand/run_verification.py', 'w', encoding='utf-8') as f:
    f.write(text)

print("Fixed line in run_verification.py successfully.")
