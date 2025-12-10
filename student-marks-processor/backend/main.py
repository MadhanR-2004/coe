from fastapi import FastAPI, File, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
import pandas as pd
import io
import re
import base64
import requests
import json
from typing import List, Dict, Optional
import PyPDF2
import pdfplumber
from datetime import datetime
import os
try:
    import fitz  # PyMuPDF
    PYMUPDF_AVAILABLE = True
except ImportError:
    PYMUPDF_AVAILABLE = False
    print("Warning: PyMuPDF not available, using alternative PDF extraction methods")

try:
    from pdf2image import convert_from_bytes
    PDF2IMAGE_AVAILABLE = True
except ImportError:
    PDF2IMAGE_AVAILABLE = False
    print("Warning: pdf2image not available, PDF to image conversion disabled")

try:
    from typhoon_ocr import ocr_document
    TYPHOON_OCR_AVAILABLE = True
except ImportError:
    TYPHOON_OCR_AVAILABLE = False
    print("Warning: typhoon_ocr not available")

from PIL import Image
import tempfile
import os
from datetime import datetime
import uvicorn

app = FastAPI(title="Student Marks Processor API", version="1.0.0")

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://localhost:3001", "http://localhost:3002"],  # React app URLs
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class DocumentProcessor:
    def __init__(self, ollama_url: str = "https://4nnc5hl6-11434.inc1.devtunnels.ms"):
        self.ollama_url = ollama_url
    
    # ---------------------------
    # Helpers for messy table rows
    # ---------------------------
    def _parse_pipe_row(self, line: str, default_course: str = "") -> Optional[Dict[str, str]]:
        """Parse a single row that uses '|' as delimiters, handling missing cells.

        Expected logical columns in order:
        Register_No | Student_Name | Dummy_Number | Attendance | Semester | Course

        - Drops a leading index column if present (e.g., '37').
        - Splits combined tokens like 'P MASTER OF...' into Attendance='P', Course='MASTER OF...'.
        - Joins any leftover cells into Course.
        """
        if '|' not in line:
            return None

        # Tokenize by pipe and trim
        cells = [c.strip() for c in line.strip().strip('|').split('|')]
        # Remove empty cells produced by repeated pipes
        cells = [c for c in cells if c != ""]
        if not cells:
            return None

        # Drop a leading index like '37'
        if cells and cells[0].isdigit() and len(cells[0]) < 12:  # register numbers are typically 12-15 digits
            cells = cells[1:]

        if not cells:
            return None

        # Try to locate register number (12-15 digits)
        reg_idx = None
        for i, c in enumerate(cells):
            if re.fullmatch(r"\d{12,15}", c):
                reg_idx = i
                break
        if reg_idx is None:
            return None

        # Build a cursor after register number
        i = reg_idx
        register_no = cells[i]
        i += 1

        # Student name: take next cell if exists
        student_name = cells[i] if i < len(cells) else ""
        i += 1

        # Dummy number
        dummy_number = ""
        if i < len(cells):
            # Some lines put N/A
            if re.fullmatch(r"\d+", cells[i]) or cells[i].upper() in {"N/A", "NA"}:
                dummy_number = cells[i]
                i += 1

        # Attendance (+ possibly stuck with course)
        attendance = ""
        semester = ""
        course_parts = []

        if i < len(cells):
            token = cells[i]
            # Cases: 'P', 'A', or 'P MASTER OF ...'
            if re.match(r"^[PA]$", token, re.IGNORECASE):
                attendance = token
                i += 1
            elif re.match(r"^[PA]\b", token, re.IGNORECASE):
                attendance = token.split()[0]
                rest = token[len(attendance):].strip()
                if rest:
                    course_parts.append(rest)
                i += 1

        # Semester
        if i < len(cells) and re.fullmatch(r"\d{1,2}", cells[i]):
            semester = cells[i]
            i += 1
        # Sometimes semester is glued with course like '1  MASTER...'; if not pure digits, leave blank

        # Remaining cells compose the course
        if i < len(cells):
            course_parts.extend(cells[i:])

        course = " ".join([p for p in course_parts if p]).strip() or default_course

        # Basic sanity: we need at least register number and name
        if not register_no or not student_name:
            return None

        return {
            "Register_No": register_no,
            "Student_Name": student_name,
            "Dummy_Number": dummy_number,
            "Attendance": attendance,
            "Semester": semester,
            "Course": course or default_course,
        }

    def _parse_pipe_table(self, text: str, default_course: str = "") -> pd.DataFrame:
        """Parse an entire block of text that appears to be pipe-delimited rows.

        Returns a DataFrame with normalized columns if at least one row is parsed.
        """
        rows = []
        for raw in text.splitlines():
            line = raw.strip()
            if not line or '|' not in line:
                continue
            parsed = self._parse_pipe_row(line, default_course)
            if parsed:
                rows.append(parsed)
        if rows:
            df = pd.DataFrame(rows)
            # Normalize attendance values
            if 'Attendance' in df.columns:
                df['Attendance'] = df['Attendance'].str.upper().replace({"PRESENT": "P", "ABSENT": "A"})
            return df
        return pd.DataFrame(columns=["Register_No", "Student_Name", "Dummy_Number", "Attendance", "Semester", "Course"])

    # ---------------------------
    # OMR-specific parsers (Dummy Number + Marks only)
    # ---------------------------
    def _parse_omr_pipe_table(self, text: str, default_course: str = "") -> pd.DataFrame:
        """Parse pipe-delimited OMR tables with headers like 'Dummy No.' and 'Marks'."""
        rows = []
        for raw in text.splitlines():
            line = raw.strip()
            if '|' not in line:
                continue
            # Skip header-ish lines
            low = line.lower()
            if ('dummy' in low and 'mark' in low) or low.startswith('| s no'):
                continue
            cells = [c.strip() for c in line.strip('|').split('|') if c.strip()]
            if not cells:
                continue
            # Heuristics: one cell is dummy (6-12 digits), another is marks (1-3 digits or AB/RA)
            dummy = None
            marks = None
            for c in cells:
                if re.fullmatch(r"\d{6,12}", c):
                    dummy = c
                elif re.fullmatch(r"\d{1,3}|AB|RA", c, re.IGNORECASE):
                    marks = c.upper()
            if dummy and marks is not None:
                rows.append({
                    'Dummy_Number': dummy,
                    'Marks': marks,
                    'Course': default_course
                })
        return pd.DataFrame(rows) if rows else pd.DataFrame(columns=['Dummy_Number', 'Marks', 'Course'])
    
    def _parse_omr_structured_table(self, text: str, default_course: str = "") -> pd.DataFrame:
        """Parse structured OMR table with Dummy No and Marks columns only."""
        rows = []
        lines = text.split('\n')
        
        # Look for the table structure
        in_table = False
        for line in lines:
            line = line.strip()
            if not line:
                continue
                
            # Check if we're entering the data table
            if re.search(r'dummy\s*no|marks', line, re.IGNORECASE):
                in_table = True
                continue
            
            # Skip separator lines
            if re.match(r'^[-_|=\s]+$', line):
                continue
                
            if in_table:
                # Look for lines with dummy number and marks
                # Pattern: number, 6-8 digit number, 1-3 digit number
                match = re.match(r'^(\d+)\s+(\d{6,8})\s+(\d{1,3}|AB|RA)\s*$', line)
                if match:
                    sno, dummy_no, marks = match.groups()
                    rows.append({
                        'Dummy_Number': dummy_no,
                        'Marks': marks.upper() if marks.upper() in ['AB', 'RA'] else marks,
                        'Course': default_course
                    })
                # Alternative pattern for lines with more spacing
                elif re.search(r'\d{6,8}', line) and re.search(r'\d{1,3}|AB|RA', line):
                    # Extract numbers from the line
                    numbers = re.findall(r'\d{6,8}|\d{1,3}|AB|RA', line)
                    if len(numbers) >= 2:
                        # Find dummy number (6-8 digits)
                        dummy_no = None
                        marks = None
                        for num in numbers:
                            if re.fullmatch(r'\d{6,8}', num):
                                dummy_no = num
                            elif re.fullmatch(r'\d{1,3}|AB|RA', num, re.IGNORECASE):
                                marks = num.upper() if num.upper() in ['AB', 'RA'] else num
                        
                        if dummy_no and marks:
                            rows.append({
                                'Dummy_Number': dummy_no,
                                'Marks': marks,
                                'Course': default_course
                            })
        
        return pd.DataFrame(rows) if rows else pd.DataFrame(columns=['Dummy_Number', 'Marks', 'Course'])

    # ---------------------------
    # Dummy-list specific parser
    # ---------------------------
    def _parse_dummy_structured_table(self, text: str, default_course: str = "") -> pd.DataFrame:
        """Parse Dummy Number List sheets extracting Register_No, Student_Name, Dummy_Number.

        Handles both pipe-delimited tables and space-aligned text lines as produced by OCR.
        The typical header is: S.No. | Register Number | Student Name | Dummy Number | Attendance | Semester
        """
        rows: List[Dict[str, str]] = []

        # Normalize newlines
        lines = [ln.strip() for ln in text.splitlines()]

        # First, try pipe-delimited rows
        for raw in lines:
            line = raw.strip()
            if '|' in line:
                # Skip header-like lines
                low = line.lower()
                if (
                    ('register' in low and 'dummy' in low)
                    or low.startswith('| s')
                    or set(line.replace('|', '').strip()) <= set('-_ ')
                ):
                    continue
                cells = [c.strip() for c in line.strip('|').split('|') if c.strip()]
                if not cells:
                    continue

                # If first cell looks like an index (<=3 digits), drop it
                if cells and re.fullmatch(r"\d{1,3}", cells[0]):
                    cells = cells[1:]

                # Expect: Register_No, Student_Name, Dummy_Number, (Attendance?), (Semester?)
                # Find register number token (12-15 digits)
                reg_idx = None
                for i, c in enumerate(cells):
                    if re.fullmatch(r"\d{12,15}", c):
                        reg_idx = i
                        break
                if reg_idx is None:
                    continue

                register_no = cells[reg_idx]
                # Student name spans following cell(s) up to dummy number
                name_tokens: List[str] = []
                dummy_number = ''
                for tok in cells[reg_idx + 1:]:
                    if re.fullmatch(r"\d{6,12}|N/?A", tok, re.IGNORECASE):
                        dummy_number = tok if tok.upper() != 'N/A' else 'N/A'
                        break
                    name_tokens.append(tok)
                student_name = ' '.join([t for t in name_tokens if t]).strip()

                if register_no and (student_name or dummy_number) and dummy_number != '':
                    rows.append({
                        'Register_No': register_no,
                        'Student_Name': student_name,
                        'Dummy_Number': dummy_number,
                        'Course': default_course,
                    })

        # If nothing found via pipes, try space-aligned regex lines
        if not rows:
            for raw in lines:
                line = raw.strip()
                if not line:
                    continue
                low = line.lower()
                # Skip headers / separators
                if (
                    'register' in low and 'student' in low and 'dummy' in low
                ) or re.fullmatch(r"[-_\s]{6,}", line):
                    continue

                # Pattern: optional index, register(12-15), name (greedy, caps/spaces/.), dummy(6-12 or N/A), optional attendance/sem
                m = re.match(
                    r"^(?:\d{1,3}\s+)?(\d{12,15})\s+([A-Z .]+?)\s+(\d{6,12}|N/?A)\b",
                    line
                )
                if m:
                    register_no, student_name, dummy_number = m.groups()
                    student_name = student_name.strip()
                    if student_name and not re.fullmatch(r"[PN]/?A?", student_name):
                        rows.append({
                            'Register_No': register_no,
                            'Student_Name': student_name,
                            'Dummy_Number': dummy_number.upper().replace('N/A', 'N/A'),
                            'Course': default_course,
                        })

        # Deduplicate by Register_No if duplicates present; keep first occurrence with non-empty fields
        if rows:
            df = pd.DataFrame(rows)
            # Clean whitespace
            for col in ['Register_No', 'Student_Name', 'Dummy_Number']:
                if col in df.columns:
                    df[col] = df[col].astype(str).str.strip()

            # Fix obvious mismatches where name repeated: group by Register_No
            def pick_name(series: pd.Series) -> str:
                vals = [v for v in series if isinstance(v, str) and v.strip()]
                if not vals:
                    return ''
                return max(vals, key=lambda s: len(s))

            def pick_dummy(series: pd.Series) -> str:
                # Prefer numeric dummy
                nums = [v for v in series if re.fullmatch(r"\d{6,12}", str(v) or '')]
                if nums:
                    return nums[0]
                # Otherwise the first non-empty (e.g., N/A)
                for v in series:
                    if str(v).strip():
                        return str(v).strip()
                return ''

            aggregated = (
                df.groupby('Register_No', as_index=False)
                  .agg({
                      'Student_Name': pick_name,
                      'Dummy_Number': pick_dummy,
                  })
            )
            aggregated['Course'] = default_course
            return aggregated

        return pd.DataFrame(columns=['Register_No', 'Student_Name', 'Dummy_Number', 'Course'])

    def _parse_omr_text_lines(self, text: str, default_course: str = "") -> pd.DataFrame:
        """Parse non-pipe OMR lines by regex, finding dummy number and marks on the same line.

        Accepts patterns like: '1  42400141  70  SEVEN ZERO' or '42400141 70'.
        """
        rows = []
        for raw in text.splitlines():
            line = raw.strip()
            if not line:
                continue
            
            # Skip header lines
            if re.search(r'dummy\s*no|marks', line, re.IGNORECASE):
                continue
                
            # Look for pattern: SNo DummyNumber Marks (ignore SNo)
            # First try to match the full pattern with serial number
            full_match = re.match(r'^(\d+)\s+(\d{6,8})\s+(\d{1,3}|AB|RA)\s*', line)
            if full_match:
                sno, dummy, marks = full_match.groups()
                rows.append({
                    'Dummy_Number': dummy, 
                    'Marks': marks.upper() if marks.upper() in ['AB', 'RA'] else marks,
                    'Course': default_course
                })
                continue
            
            # Fallback: find dummy number and marks without serial number
            m_dummy = re.search(r"\b(\d{6,8})\b", line)
            if not m_dummy:
                continue
            dummy = m_dummy.group(1)
            
            # Find marks appearing after dummy; allow AB/RA
            post = line[m_dummy.end():]
            m_marks = re.search(r"\b(\d{1,3}|AB|RA)\b", post, re.IGNORECASE)
            if not m_marks:
                continue
            marks = m_marks.group(1).upper()
            
            rows.append({
                'Dummy_Number': dummy, 
                'Marks': marks, 
                'Course': default_course
            })
        return pd.DataFrame(rows) if rows else pd.DataFrame(columns=['Dummy_Number', 'Marks', 'Course'])

    def save_image_to_temp(self, img):
        """Save PIL image to a temporary PNG file and return the path."""
        import tempfile
        temp_file = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
        img.save(temp_file.name, format="PNG")
        return temp_file.name

    def _consolidate_student_rows(self, df: pd.DataFrame) -> pd.DataFrame:
        """Consolidate multiple rows per Register_No by choosing the most complete values.

        Rules:
        - Keep first non-empty Student_Name (longer name preferred).
        - Prefer numeric Dummy_Number; if multiple, keep the first.
        - Attendance: prefer 'P' over 'A' over blank.
        - Semester: keep first numeric.
        - Course: keep longest non-empty.
        """
        if df is None or df.empty or 'Register_No' not in df.columns:
            return df

        def pick_name(series):
            vals = [v for v in series if isinstance(v, str) and v.strip()]
            if not vals:
                return ''
            return max(vals, key=lambda s: len(s))

        def pick_dummy(series):
            for v in series:
                if isinstance(v, str) and re.fullmatch(r"\d+", v):
                    return v
            for v in series:
                if isinstance(v, str) and v.strip():
                    return v
            return ''

        def pick_att(series):
            order = {'P': 2, 'A': 1, '': 0, None: 0}
            norm = [(order.get((str(v).upper() if v else ''), 0), (str(v).upper() if v else '')) for v in series]
            norm.sort(reverse=True)
            return norm[0][1] if norm else ''

        def pick_sem(series):
            for v in series:
                if isinstance(v, str) and re.fullmatch(r"\d{1,2}", v):
                    return v
            return ''

        def pick_course(series):
            vals = [v for v in series if isinstance(v, str) and v.strip()]
            if not vals:
                return ''
            return max(vals, key=lambda s: len(s))

        agg = {
            'Student_Name': pick_name,
            'Dummy_Number': pick_dummy,
            'Attendance': pick_att,
            'Semester': pick_sem,
            'Course': pick_course,
        }

        # Include Page if present: keep the minimum (first page seen)
        if 'Page' in df.columns:
            agg['Page'] = 'min'

        # Build consolidated frame
        keep_cols = ['Register_No', 'Student_Name', 'Dummy_Number', 'Attendance', 'Semester', 'Course']
        if 'Page' in df.columns and 'Page' not in keep_cols:
            keep_cols.append('Page')
        df2 = df[keep_cols].copy()
        consolidated = df2.groupby('Register_No', as_index=False).agg(agg)
        return consolidated

    def call_typhoon_ocr(self, img_path):
        """Call Typhoon-OCR to extract markdown from image - exact same as your working code"""
        try:
            markdown = ocr_document(
                img_path,
                base_url=f"{self.ollama_url}/v1",
                api_key="ollama",
                model="scb10x/typhoon-ocr-7b:latest"
            )
            return markdown
        except Exception as e:
            return f"Error: {str(e)}"
    
    def extract_course_name_from_markdown(self, markdown_text):
        """Extract course name from markdown text"""
        lines = markdown_text.split('\n')
        
        # Look for specific patterns in the markdown
        for line in lines[:15]:  # Check first 15 lines
            line = line.strip()
            
            # Look for "Course Code : P23MCA102 - OPERATING SYSTEMS" pattern
            if re.search(r'Course Code\s*:\s*[A-Z0-9]+\s*-\s*(.+)', line, re.IGNORECASE):
                match = re.search(r'Course Code\s*:\s*[A-Z0-9]+\s*-\s*(.+)', line, re.IGNORECASE)
                return match.group(1).strip()

            # Also accept "Course : P23MCA102 - OPERATING SYSTEMS" pattern
            if re.search(r'Course\s*:\s*[A-Z0-9]+\s*-\s*(.+)', line, re.IGNORECASE):
                match = re.search(r'Course\s*:\s*[A-Z0-9]+\s*-\s*(.+)', line, re.IGNORECASE)
                return match.group(1).strip()
            
            # Look for "Programme : MASTER OF COMPUTER APPLICATIONS" pattern
            if re.search(r'Programme\s*:\s*(.+)', line, re.IGNORECASE):
                match = re.search(r'Programme\s*:\s*(.+)', line, re.IGNORECASE)
                return match.group(1).strip()
            
            # Look for course code patterns like "P23MCA102	OPERATING SYSTEMS"
            if re.search(r'P\d{2}[A-Z]{3}\d{3}\s+(.+)', line):
                match = re.search(r'P\d{2}[A-Z]{3}\d{3}\s+(.+)', line)
                course_name = match.group(1).strip()
                if len(course_name) > 3:  # Valid course name
                    return course_name
        
        # Fallback: look for degree patterns
        for line in lines[:10]:
            if re.search(r'\b(MASTER OF COMPUTER APPLICATIONS|MCA|OPERATING SYSTEMS)\b', line, re.IGNORECASE):
                return line.strip()
        
        return "Unknown Course"
    
    def parse_student_table_from_markdown(self, markdown_text, course_name, doc_type, page_num=1):
        """Parse student table from markdown - based on your sample data structure"""
        try:
            # OMR flow: extract Dummy_Number and Marks only
            if doc_type == "omr":
                # Try structured table parsing first (best for OMR sheets)
                omr_df = self._parse_omr_structured_table(markdown_text, course_name)
                if not omr_df.empty:
                    omr_df['Page'] = page_num
                    return omr_df
                
                # Fallback to pipe table parsing
                if '|' in markdown_text:
                    omr_df = self._parse_omr_pipe_table(markdown_text, course_name)
                    if not omr_df.empty:
                        omr_df['Page'] = page_num
                        return omr_df
                
                # Final fallback to text-line regex parsing
                omr_df = self._parse_omr_text_lines(markdown_text, course_name)
                if not omr_df.empty:
                    omr_df['Page'] = page_num
                    return omr_df
                # If still empty, continue to generic parsing just in case

            # Dummy flow: prefer dedicated structured parser
            if doc_type == "dummy":
                dummy_df = self._parse_dummy_structured_table(markdown_text, course_name)
                if not dummy_df.empty:
                    dummy_df['Page'] = page_num
                    return dummy_df

            # First, handle pipe-delimited rows which are common in OCR markdown output
            if '|' in markdown_text:
                df_pipe = self._parse_pipe_table(markdown_text, course_name)
                if not df_pipe.empty:
                    # Add page/course metadata
                    df_pipe['Course'] = df_pipe['Course'].replace({"": course_name}).fillna(course_name)
                    df_pipe['Page'] = page_num
                    return df_pipe

            lines = markdown_text.split('\n')
            student_data = []
            
            # Look for the student table section
            in_student_table = False
            for line in lines:
                line = line.strip()
                
                # Check if we're entering the student data section
                if 'Register Number' in line and 'Student Name' in line:
                    in_student_table = True
                    continue
                
                # If we're in the student table, look for student records
                if in_student_table and line:
                    # Look for lines that start with register numbers (14-15 digits)
                    if re.match(r'^\d{14,15}', line):
                        # Split by tabs or multiple spaces
                        parts = re.split(r'\t+|\s{2,}', line.strip())
                        
                        if len(parts) >= 4:  # Register Number, Student Name, Dummy Number, Attendance
                            register_no = parts[0].strip()
                            student_name = parts[1].strip()
                            dummy_number = parts[2].strip() if len(parts) > 2 else ""
                            attendance = parts[3].strip() if len(parts) > 3 else ""
                            semester = parts[4].strip() if len(parts) > 4 else ""
                            
                            if doc_type == "dummy":
                                student_data.append({
                                    'Register_No': register_no,
                                    'Student_Name': student_name,
                                    'Dummy_Number': dummy_number,
                                    'Attendance': attendance,
                                    'Semester': semester,
                                    'Course': course_name,
                                    'Page': page_num
                                })
                            elif doc_type == "omr":
                                # For OMR: only dummy number and marks
                                student_data.append({
                                    'Dummy_Number': register_no,  # First column is dummy number in OMR
                                    'Marks': student_name,  # Second column is marks
                                    'Course': course_name,
                                    'Page': page_num
                                })
                    
                    # Stop if we hit another section
                    elif line.startswith('---') or 'Course Code' in line:
                        break
            
            if student_data:
                df = pd.DataFrame(student_data)
                # Keep all rows; consolidate after combining pages
                return df
            else:
                # If no structured table found, try alternative parsing
                return self.fallback_parse_markdown(markdown_text, course_name)
                
        except Exception as e:
            print(f"Error parsing student table: {str(e)}")
            return self.fallback_parse_markdown(markdown_text, course_name)
    
    def fallback_parse_markdown(self, markdown_text, course_name):
        """Fallback method to parse markdown when structured parsing fails"""
        lines = markdown_text.split('\n')
        data = []
        
        for line in lines:
            line = line.strip()
            # Look for lines that contain register numbers (14-15 digits)
            if re.search(r'\d{14,15}', line):
                # Split by tabs, multiple spaces, or common delimiters
                parts = re.split(r'\t+|\s{2,}|,', line)
                parts = [p.strip() for p in parts if p.strip()]
                
                if len(parts) >= 2:  # At least register number and name
                    row = {
                        'Register_No': parts[0],
                        'Student_Name': parts[1] if len(parts) > 1 else '',
                        'Dummy_Number': parts[2] if len(parts) > 2 else '',
                        'Attendance': parts[3] if len(parts) > 3 else '',
                        'Semester': parts[4] if len(parts) > 4 else '',
                        'Course': course_name
                    }
                    data.append(row)
        
        if data:
            df = pd.DataFrame(data)
            return df
        
        # If all else fails, return empty DataFrame
        return pd.DataFrame(columns=['Register_No', 'Student_Name', 'Course'])
    
    def check_ollama_connection(self) -> bool:
        """Check if Ollama is running"""
        try:
            response = requests.get(f"{self.ollama_url}/api/tags")
            return response.status_code == 200
        except:
            return False
    
    def get_available_models(self) -> List[str]:
        """Get list of available Ollama models"""
        try:
            response = requests.get(f"{self.ollama_url}/api/tags")
            if response.status_code == 200:
                models = response.json().get('models', [])
                return [model['name'] for model in models]
        except:
            pass
        return []
    
    def extract_text_from_pdf(self, pdf_file, method="pdfplumber") -> str:
        """Extract text from PDF using specified method"""
        text = ""
        try:
            if method == "pdfplumber":
                with pdfplumber.open(pdf_file) as pdf:
                    for page in pdf.pages:
                        page_text = page.extract_text()
                        if page_text:
                            text += page_text + "\n\n"
            
            elif method == "pymupdf" and PYMUPDF_AVAILABLE:
                pdf_file.seek(0)
                doc = fitz.open(stream=pdf_file.read(), filetype="pdf")
                for page in doc:
                    text += page.get_text() + "\n\n"
                doc.close()
            
            elif method == "pypdf2":
                pdf_reader = PyPDF2.PdfReader(pdf_file)
                for page in pdf_reader.pages:
                    text += page.extract_text() + "\n\n"
        
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"PDF extraction failed: {str(e)}")
        
        return text
    
    def query_ollama(self, model: str, prompt: str) -> str:
        """Send query to Ollama model"""
        try:
            payload = {
                "model": model,
                "prompt": prompt,
                "stream": False
            }
            
            response = requests.post(
                f"{self.ollama_url}/api/generate",
                json=payload,
                timeout=120
            )
            
            if response.status_code == 200:
                return response.json().get('response', '')
            else:
                raise HTTPException(status_code=500, detail=f"Ollama API error: {response.status_code}")
        
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Error querying Ollama: {str(e)}")
    
    def query_ollama_vision(self, model: str, prompt: str, image_base64: str) -> str:
        """Send query to Ollama vision model with image"""
        try:
            payload = {
                "model": model,
                "prompt": prompt,
                "images": [image_base64],
                "stream": False
            }
            
            response = requests.post(
                f"{self.ollama_url}/api/generate",
                json=payload,
                timeout=120
            )
            
            if response.status_code == 200:
                return response.json().get('response', '')
            else:
                raise HTTPException(status_code=500, detail=f"Ollama Vision API error: {response.status_code}")
        
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Error querying Ollama Vision: {str(e)}")
    
    def process_provisional_pdf(self, pdf_file, model: str) -> pd.DataFrame:
        """Process provisional PDF with text extraction, fallback to OCR if needed"""
        pdf_text = self.extract_text_from_pdf(pdf_file)
        try:
            df = self.extract_marks_from_text(pdf_text)
            return df
        except HTTPException as e:
            # Fallback to OCR if no student data found
            if 'No student data found' in str(e.detail):
                pdf_file.seek(0)
                file_content = pdf_file.read()
                return self.process_scanned_document(file_content, "scb10x/typhoon-ocr-7b:latest", "provisional")
            else:
                raise
    
    def extract_marks_from_text(self, pdf_text: str) -> pd.DataFrame:
        """Extract marks using simple text processing (like in main.py)"""
        try:
            # Extract subject codes from the PDF text
            subject_line = None
            for line in pdf_text.splitlines():
                if line.strip().startswith('Subject Code'):
                    subject_line = line.strip()
                    break
            
            if subject_line:
                subject_codes = subject_line.replace('Subject Code', '').strip().split()
                subject_cols = [code + '_SEE' for code in subject_codes]
            else:
                # Default subject columns if not found
                subject_cols = ['P23MAT101F_SEE', 'P23MCA101_SEE', 'P23MCA102_SEE', 
                               'P23MCA103_SEE', 'P23MCA104_SEE', 'P23MCA106_SEE', 
                               'P23MCA107_SEE', 'P23MCA108_SEE', 'GENTCT_SEE']
            
            # Find student data lines
            sample_lines = [line for line in pdf_text.splitlines() 
                           if re.search(r'\d{12,15}\s+[A-Z][A-Z ]+\d', line)]
            
            data = []
            for line in sample_lines:
                # Extract Register No and Name
                parts = line.split()
                if len(parts) < 3:
                    continue
                    
                reg_no = parts[0]
                name_parts = []
                idx = 1
                
                # Find where the name ends (first numeric value or special mark)
                while idx < len(parts) and not parts[idx].replace('.', '').isdigit() and parts[idx] not in ['AB', 'RA']:
                    name_parts.append(parts[idx])
                    idx += 1
                
                name = ' '.join(name_parts)
                marks_data = parts[idx:]
                
                # Extract SEE marks (first column of each subject group of 5)
                see_marks = []
                for i in range(0, len(marks_data), 5):
                    if i < len(marks_data):
                        mark = marks_data[i]
                        # Remove 'P' suffix if present
                        if mark.endswith('P'):
                            mark = mark[:-1]
                        see_marks.append(mark)
                
                # Pad marks to match subject_cols length
                while len(see_marks) < len(subject_cols):
                    see_marks.append('N/A')
                
                # Create row data
                row = {'Register_No': reg_no, 'Student_Name': name}
                for i, col in enumerate(subject_cols):
                    row[col] = see_marks[i] if i < len(see_marks) else 'N/A'
                
                data.append(row)
            
            if not data:
                raise HTTPException(status_code=400, detail="No student data found in PDF")
            
            return pd.DataFrame(data)
            
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Error extracting marks: {str(e)}")
    
    def process_scanned_document(self, file_content: bytes, model: str, doc_type: str) -> pd.DataFrame:
        """Process scanned document using exact same method as your working Streamlit code"""
        if not TYPHOON_OCR_AVAILABLE:
            raise HTTPException(status_code=500, detail="typhoon_ocr library not available. Please install it: pip install typhoon-ocr")
        
        all_dataframes = []
        
        # Convert file to images (handle multi-page PDFs) - exact same as your code
        if file_content[:4] == b'%PDF':
            # PDF file - convert all pages to images
            try:
                if not PDF2IMAGE_AVAILABLE:
                    raise HTTPException(status_code=400, detail="pdf2image library required for PDF processing. Please install it.")
                
                # For OMR, try text extraction first (faster, robust for digital PDFs)
                if doc_type == 'omr':
                    try:
                        pdf_text = self.extract_text_from_pdf(io.BytesIO(file_content), method='pdfplumber')
                        course_name = self.extract_course_name_from_markdown(pdf_text)
                        df_omr_text = self._parse_omr_text_lines(pdf_text, course_name)
                        if not df_omr_text.empty:
                            return df_omr_text
                    except Exception:
                        # Ignore and fall back to OCR
                        pass

                images = convert_from_bytes(file_content)
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"Failed to convert PDF to images: {str(e)}")
        else:
            # Single image file
            try:
                image = Image.open(io.BytesIO(file_content))
                images = [image]
            except Exception as e:
                raise HTTPException(status_code=400, detail=f"Invalid image file: {str(e)}")
        
        # Process each page/image - exact same as your working code
        for page_num, selected_image in enumerate(images, 1):
            try:
                # Save image to temp file - exact same as your save_image_to_temp function
                img_path = self.save_image_to_temp(selected_image)
                
                # Extract using Typhoon-OCR - exact same as your call_typhoon_ocr function
                result = self.call_typhoon_ocr(img_path)
                
                # Clean up temp file
                try:
                    os.unlink(img_path)
                except:
                    pass
                
                if not result or "Error:" in result:
                    print(f"Warning: Failed to extract data from page {page_num}: {result}")
                    continue
                
                # Extract course name from markdown
                course_name = self.extract_course_name_from_markdown(result)
                
                # Parse student table from markdown
                df = self.parse_student_table_from_markdown(result, course_name, doc_type, page_num)
                
                if not df.empty:
                    all_dataframes.append(df)
                    print(f"Successfully processed page {page_num}: {len(df)} students found")
                    
            except Exception as e:
                print(f"Warning: Error processing page {page_num}: {str(e)}")
                continue
        
        # Combine all dataframes
        if all_dataframes:
            combined_df = pd.concat(all_dataframes, ignore_index=True)
            # Return as-is; keep all rows including duplicates
            return combined_df
        else:
            raise HTTPException(status_code=400, detail="No student data found in any page of the document")
    
    def parse_csv_response(self, csv_response: str) -> pd.DataFrame:
        """Parse CSV response from Ollama into DataFrame"""
        try:
            lines = csv_response.strip().split('\n')
            
            # Find the header line and data lines
            header_line = None
            data_lines = []
            
            for i, line in enumerate(lines):
                if 'Register_No' in line or 'register' in line.lower() or 'RegNo' in line:
                    header_line = line
                    data_lines = lines[i+1:]
                    break
            
            if not header_line:
                # Try to find data without explicit header
                for line in lines:
                    if re.match(r'^\d{10,15}', line.strip()):
                        data_lines.append(line)
            
            if not data_lines:
                raise HTTPException(status_code=400, detail="No data found in AI response")
            
            # Create DataFrame
            if header_line:
                csv_content = header_line + '\n' + '\n'.join(data_lines)
                df = pd.read_csv(io.StringIO(csv_content))
            else:
                # Create basic structure
                first_row = data_lines[0].split(',')
                columns = ['Register_No', 'Student_Name'] + [f'Subject_{i}_SEE' for i in range(len(first_row) - 2)]
                data = [line.split(',') for line in data_lines]
                df = pd.DataFrame(data, columns=columns[:len(data[0])] if data else columns)
            
            return df
        
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Error parsing CSV response: {str(e)}")

# Initialize processor
processor = DocumentProcessor()

# Persistent directories
UPLOAD_DIR = "uploads"
TEMP_DIR = "temp" 
METADATA_FILE = "file_metadata.json"

# Create directories if they don't exist
os.makedirs(UPLOAD_DIR, exist_ok=True)
os.makedirs(f"{UPLOAD_DIR}/provisional", exist_ok=True)
os.makedirs(f"{UPLOAD_DIR}/dummy", exist_ok=True)
os.makedirs(f"{UPLOAD_DIR}/omr", exist_ok=True)
os.makedirs(TEMP_DIR, exist_ok=True)

# In-memory storage for uploaded data
stored_data = {
    "provisional": None,
    "dummy": None,
    "omr": None
}

# Load persistent file metadata
def load_file_metadata():
    if os.path.exists(METADATA_FILE):
        try:
            with open(METADATA_FILE, 'r') as f:
                return json.load(f)
        except Exception as e:
            print(f"Error loading metadata: {e}")
    return {"provisional": [], "dummy": [], "omr": []}

def save_file_metadata(metadata):
    try:
        with open(METADATA_FILE, 'w') as f:
            json.dump(metadata, f, indent=2)
    except Exception as e:
        print(f"Error saving metadata: {e}")

# Store file metadata
file_metadata = load_file_metadata()

@app.get("/")
async def root():
    return {"message": "Student Marks Processor API"}

@app.get("/health")
async def health_check():
    ollama_status = processor.check_ollama_connection()
    models = processor.get_available_models() if ollama_status else []
    
    return {
        "status": "healthy",
        "ollama_connected": ollama_status,
        "available_models": models
    }

@app.get("/models")
async def get_models():
    if not processor.check_ollama_connection():
        raise HTTPException(status_code=503, detail="Ollama service not available")
    
    models = processor.get_available_models()
    return {"models": models}

@app.post("/process/provisional")
async def process_provisional(
    file: UploadFile = File(...),
    custom_name: str = None,
    course_name: str = "Unknown Course",
    selected_course: str = None
):
    if not file.filename.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files are supported for provisional documents")
    
    try:
        content = await file.read()
        df = processor.process_provisional_pdf(io.BytesIO(content), "none")
        
        # If a specific course is selected, filter to only relevant columns
        if selected_course and selected_course != "All Courses":
            # Keep basic info columns and the selected course marks
            keep_columns = ['Register_No', 'Student_Name']
            
            # Find the column that matches the selected course
            course_column = None
            for col in df.columns:
                if selected_course.lower() in col.lower():
                    course_column = col
                    break
            
            if course_column:
                keep_columns.append(course_column)
                df = df[keep_columns]
                # Rename the course column to a standard name
                df = df.rename(columns={course_column: 'SEE_Marks'})
            
            # Set course name
            df['Course'] = selected_course
        else:
            # Add course name to all records
            df['Course'] = course_name
        
        # Store data locally
        stored_data["provisional"] = df
        
        # Generate file metadata
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        file_id = f"provisional_{timestamp}"
        display_name = custom_name if custom_name else f"Provisional - {selected_course or course_name} {timestamp}"
        filename = f"provisional_marks_{timestamp}.xlsx"
        filepath = os.path.join(UPLOAD_DIR, "provisional", filename)
        
        # Save to permanent uploads directory
        df.to_excel(filepath, index=False)
        
        # Store file metadata
        file_info = {
            "id": file_id,
            "display_name": display_name,
            "original_filename": file.filename,
            "filename": filename,
            "file_path": filepath,
            "download_filename": filename,
            "created_at": datetime.now().isoformat(),
            "total_records": len(df),
            "columns": list(df.columns),
            "course": selected_course or course_name
        }
        file_metadata["provisional"].append(file_info)
        save_file_metadata(file_metadata)
        
        return {
            "message": "Provisional PDF processed successfully (using text extraction)",
            "data": df.to_dict('records'),
            "download_url": f"/download/{filename}",
            "total_students": len(df),
            "columns": list(df.columns),
            "processing_method": "text_extraction",
            "file_info": file_info
        }
    
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/extract-courses")
async def extract_courses_from_provisional(file: UploadFile = File(...)):
    """Extract available courses/subjects from provisional PDF to allow user selection"""
    if not file.filename.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")
    
    try:
        content = await file.read()
        df = processor.process_provisional_pdf(io.BytesIO(content), "none")
        
        # Extract course names from column headers
        # Look for columns that contain "SEE" or course-like patterns
        course_columns = []
        for col in df.columns:
            # Skip basic info columns
            if col.lower() in ['register_no', 'student_name', 'course']:
                continue
            
            # Look for subject/course columns (usually contain SEE marks)
            if 'see' in col.lower() or 'mark' in col.lower() or len(col) > 10:
                # Clean up the column name to extract course name
                course_name = col.replace('_SEE', '').replace('SEE', '').replace('_', ' ').strip()
                if course_name and course_name not in course_columns:
                    course_columns.append(course_name)
        
        return {
            "available_courses": course_columns,
            "total_courses": len(course_columns),
            "sample_data": df.head(2).to_dict(orient='records') if len(df) > 0 else []
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/process/dummy")
async def process_dummy(
    file: UploadFile = File(...),
    custom_name: str = None
):
    try:
        content = await file.read()
        df = processor.process_scanned_document(content, "scb10x/typhoon-ocr-7b:latest", "dummy")
        
        # Store data locally
        stored_data["dummy"] = df
        
        # Generate file metadata
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        file_id = f"dummy_{timestamp}"
        display_name = custom_name if custom_name else f"Dummy Document {timestamp}"
        filename = f"dummy_marks_{timestamp}.xlsx"
        filepath = os.path.join(UPLOAD_DIR, "dummy", filename)
        
        # Save to permanent uploads directory
        df.to_excel(filepath, index=False)
        
        # Store file metadata
        file_info = {
            "id": file_id,
            "display_name": display_name,
            "original_filename": file.filename,
            "filename": filename,
            "file_path": filepath,
            "download_filename": filename,
            "created_at": datetime.now().isoformat(),
            "total_records": len(df),
            "columns": list(df.columns)
        }
        file_metadata["dummy"].append(file_info)
        save_file_metadata(file_metadata)
        
        return {
            "message": "Dummy document processed successfully using Typhoon-OCR",
            "data": df.to_dict('records'),
            "download_url": f"/download/{filename}",
            "total_students": len(df),
            "columns": list(df.columns),
            "file_info": file_info
        }
    
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/process/omr")
async def process_omr(
    file: UploadFile = File(...),
    custom_name: str = None
):
    try:
        content = await file.read()
        df = processor.process_scanned_document(content, "scb10x/typhoon-ocr-7b:latest", "omr")
        
        # Store data locally
        stored_data["omr"] = df
        
        # Generate file metadata
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        file_id = f"omr_{timestamp}"
        display_name = custom_name if custom_name else f"OMR Sheet {timestamp}"
        filename = f"omr_marks_{timestamp}.xlsx"
        filepath = os.path.join(UPLOAD_DIR, "omr", filename)
        
        # Save to permanent uploads directory
        df.to_excel(filepath, index=False)
        
        # Store file metadata
        file_info = {
            "id": file_id,
            "display_name": display_name,
            "original_filename": file.filename,
            "filename": filename,
            "file_path": filepath,
            "download_filename": filename,
            "created_at": datetime.now().isoformat(),
            "total_records": len(df),
            "columns": list(df.columns)
        }
        file_metadata["omr"].append(file_info)
        save_file_metadata(file_metadata)
        
        return {
            "message": "OMR document processed successfully using Typhoon-OCR",
            "data": df.to_dict('records'),
            "download_url": f"/download/{filename}",
            "total_students": len(df),
            "columns": list(df.columns),
            "file_info": file_info,
            "extracted_fields": {
                "dummy_numbers": len(df['Dummy_Number'].unique()) if 'Dummy_Number' in df.columns else 0,
                "marks_entries": len(df['Marks'].unique()) if 'Marks' in df.columns else 0
            }
        }
    
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/download/{filename}")
async def download_file(filename: str):
    # Check temp directory first (for comparison results)
    temp_filepath = os.path.join(TEMP_DIR, filename)
    if os.path.exists(temp_filepath):
        return FileResponse(
            path=temp_filepath,
            filename=filename,
            media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        )
    
    # Check uploads directories
    for file_type in ['provisional', 'dummy', 'omr']:
        upload_filepath = os.path.join(UPLOAD_DIR, file_type, filename)
        if os.path.exists(upload_filepath):
            return FileResponse(
                path=upload_filepath,
                filename=filename,
                media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            )
    
    raise HTTPException(status_code=404, detail="File not found")

@app.get("/stored-data")
async def get_stored_data():
    """Get all stored data status"""
    return {
        "provisional": stored_data["provisional"] is not None,
        "dummy": stored_data["dummy"] is not None,
        "omr": stored_data["omr"] is not None,
        "provisional_count": len(stored_data["provisional"]) if stored_data["provisional"] is not None else 0,
        "dummy_count": len(stored_data["dummy"]) if stored_data["dummy"] is not None else 0,
        "omr_count": len(stored_data["omr"]) if stored_data["omr"] is not None else 0
    }

@app.post("/compare-data")
async def compare_data(
    provisional_file_id: str,
    dummy_file_id: str,
    omr_file_id: str,
    selected_subject: str = None
):
    """Compare provisional and OMR data via dummy mapping with file selection"""
    
    if not provisional_file_id or not dummy_file_id or not omr_file_id:
        raise HTTPException(status_code=400, detail="All file IDs (provisional, dummy, OMR) must be provided")
    
    # Load the selected files
    provisional_df = None
    dummy_df = None
    omr_df = None
    
    # Find and load provisional file
    for file_info in file_metadata["provisional"]:
        if file_info["id"] == provisional_file_id:
            provisional_df = pd.read_excel(file_info["file_path"])
            break
    
    # Find and load dummy file
    for file_info in file_metadata["dummy"]:
        if file_info["id"] == dummy_file_id:
            dummy_df = pd.read_excel(file_info["file_path"])
            break
    
    # Find and load OMR file
    for file_info in file_metadata["omr"]:
        if file_info["id"] == omr_file_id:
            omr_df = pd.read_excel(file_info["file_path"])
            break
    
    if provisional_df is None or dummy_df is None or omr_df is None:
        raise HTTPException(status_code=400, detail="One or more selected files not found")
    
    try:
        # Create comparison data
        comparison_results = []
        
        # Merge data based on Register_No -> Dummy_Number -> OMR
        merged_data = provisional_df.merge(
            dummy_df[['Register_No', 'Dummy_Number']], 
            on='Register_No', 
            how='left'
        )
        
        merged_data = merged_data.merge(
            omr_df[['Dummy_Number', 'Marks']], 
            on='Dummy_Number', 
            how='left'
        )
        
        for _, row in merged_data.iterrows():
            # Extract SEE marks from provisional
            provisional_marks = None
            
            if selected_subject:
                # Use the selected subject column
                for col in row.index:
                    if selected_subject.lower() in col.lower() and 'see' in col.lower():
                        provisional_marks = row[col]
                        break
            else:
                # Use the first SEE column found
                for col in row.index:
                    if 'SEE' in str(col) and pd.notna(row[col]):
                        provisional_marks = row[col]
                        break
            
            omr_marks = row.get('Marks', None)
            
            # Compare marks
            marks_match = False
            if provisional_marks and omr_marks:
                # Clean marks for comparison
                prov_clean = str(provisional_marks).replace('P', '').strip()
                omr_clean = str(omr_marks).strip()
                marks_match = prov_clean == omr_clean
            
            comparison_results.append({
                'Register_No': row['Register_No'],
                'Student_Name': row['Student_Name'],
                'Dummy_Number': row.get('Dummy_Number', 'N/A'),
                'Provisional_Marks': provisional_marks,
                'OMR_Marks': omr_marks,
                'Selected_Subject': selected_subject or 'First SEE Column',
                'Marks_Match': marks_match,
                'Status': 'Match' if marks_match else 'Mismatch'
            })
        
        # Save comparison results
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        filename = f"comparison_results_{timestamp}.xlsx"
        filepath = os.path.join(TEMP_DIR, filename)
        
        comparison_df = pd.DataFrame(comparison_results)
        comparison_df.to_excel(filepath, index=False)
        
        return {
            "message": "Data comparison completed",
            "data": comparison_results,
            "download_url": f"/download/{filename}",
            "total_records": len(comparison_results),
            "matches": sum(1 for r in comparison_results if r['Marks_Match']),
            "mismatches": sum(1 for r in comparison_results if not r['Marks_Match']),
            "selected_subject": selected_subject
        }
    
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/files/{file_type}/{file_id}/subjects")
async def get_file_subjects(file_type: str, file_id: str):
    """Get available subjects from a provisional file"""
    if file_type != "provisional":
        raise HTTPException(status_code=400, detail="Subjects can only be extracted from provisional files")
    
    # Find the file
    for file_info in file_metadata["provisional"]:
        if file_info["id"] == file_id:
            try:
                df = pd.read_excel(file_info["file_path"])
                subjects = []
                
                for col in df.columns:
                    if 'see' in col.lower() and col.lower() not in ['register_no', 'student_name', 'course']:
                        # Extract subject name from columns like "P23MCA101_SEE" -> "P23MCA101"
                        subject_name = col.replace('_SEE', '').replace('SEE', '').strip()
                        if subject_name and subject_name not in subjects:
                            subjects.append(subject_name)
                
                return {
                    "subjects": subjects,
                    "total_subjects": len(subjects),
                    "file_name": file_info["display_name"]
                }
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"Failed to load file: {str(e)}")
    
    raise HTTPException(status_code=404, detail="File not found")

@app.post("/clear-data")
async def clear_all_data():
    """Clear all stored data"""
    global stored_data, file_metadata
    stored_data = {
        "provisional": None,
        "dummy": None,
        "omr": None
    }
    file_metadata = {
        "provisional": [],
        "dummy": [],
        "omr": []
    }
    
    # Clear metadata file
    save_file_metadata(file_metadata)
    
    # Optional: Clear temp files
    try:
        import shutil
        if os.path.exists(TEMP_DIR):
            shutil.rmtree(TEMP_DIR)
        os.makedirs(TEMP_DIR, exist_ok=True)
    except:
        pass
    
    return {"message": "All data cleared successfully"}

@app.get("/files")
async def get_all_files():
    """Get list of all uploaded files with metadata"""
    return {
        "files": file_metadata,
        "total_files": sum(len(files) for files in file_metadata.values())
    }

@app.post("/files/{file_type}/{file_id}/rename")
async def rename_file(file_type: str, file_id: str, new_name: str):
    """Rename a specific file"""
    if file_type not in file_metadata:
        raise HTTPException(status_code=400, detail="Invalid file type")
    
    # Find and update the file metadata
    for file_info in file_metadata[file_type]:
        if file_info["id"] == file_id:
            file_info["display_name"] = new_name
            save_file_metadata(file_metadata)
            return {"message": f"File renamed to {new_name}", "file": file_info}
    
    raise HTTPException(status_code=404, detail="File not found")

@app.delete("/files/{file_type}/{file_id}")
async def delete_file(file_type: str, file_id: str):
    """Delete a specific file"""
    if file_type not in file_metadata:
        raise HTTPException(status_code=400, detail="Invalid file type")
    
    # Find and remove the file metadata
    for i, file_info in enumerate(file_metadata[file_type]):
        if file_info["id"] == file_id:
            # Remove from metadata
            removed_file = file_metadata[file_type].pop(i)
            
            # Save updated metadata
            save_file_metadata(file_metadata)
            
            # Remove physical file if it exists
            try:
                if os.path.exists(removed_file["file_path"]):
                    os.remove(removed_file["file_path"])
            except:
                pass
            
            # If this was the currently loaded data, clear it
            if file_type in stored_data and stored_data[file_type] is not None:
                if len(file_metadata[file_type]) == 0:
                    stored_data[file_type] = None
            
            return {"message": f"File {removed_file['display_name']} deleted successfully"}
    
    raise HTTPException(status_code=404, detail="File not found")

@app.post("/files/{file_type}/{file_id}/load")
async def load_file(file_type: str, file_id: str):
    """Load a specific file as the active dataset"""
    if file_type not in file_metadata:
        raise HTTPException(status_code=400, detail="Invalid file type")
    
    # Find the file
    for file_info in file_metadata[file_type]:
        if file_info["id"] == file_id:
            try:
                # Load the Excel file
                df = pd.read_excel(file_info["file_path"])
                stored_data[file_type] = df
                return {"message": f"Loaded {file_info['display_name']} as active {file_type} dataset"}
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"Failed to load file: {str(e)}")
    
    raise HTTPException(status_code=404, detail="File not found")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
