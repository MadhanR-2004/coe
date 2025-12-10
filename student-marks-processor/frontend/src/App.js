import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Upload, Download, CheckCircle, AlertCircle, FileText, Image, Scan, BarChart3, Trash2, RefreshCw } from 'lucide-react';
import FileUploader from './components/FileUploader';
import DataTable from './components/DataTable';
import StatusCard from './components/StatusCard';

const API_BASE_URL = 'http://localhost:8000';

function App() {
  const [health, setHealth] = useState(null);
  const [availableModels, setAvailableModels] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [activeTab, setActiveTab] = useState('provisional');
  const [processedData, setProcessedData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [storedData, setStoredData] = useState({
    provisional: false,
    dummy: false,
    omr: false,
    provisional_count: 0,
    dummy_count: 0,
    omr_count: 0
  });
  const [comparisonResults, setComparisonResults] = useState(null);
  const [availableCourses, setAvailableCourses] = useState([]);
  const [selectedCourse, setSelectedCourse] = useState('');
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [uploadedFile, setUploadedFile] = useState(null);
  const [allFiles, setAllFiles] = useState(() => {
    // Try to load files from localStorage on initial load
    try {
      const savedFiles = localStorage.getItem('studentMarkProcessor_files');
      return savedFiles ? JSON.parse(savedFiles) : { provisional: [], dummy: [], omr: [] };
    } catch {
      return { provisional: [], dummy: [], omr: [] };
    }
  });
  const [showNamingDialog, setShowNamingDialog] = useState(false);
  const [currentFile, setCurrentFile] = useState(null);
  const [customFileName, setCustomFileName] = useState('');
  const [selectedFiles, setSelectedFiles] = useState({
    provisional: '',
    dummy: '',
    omr: ''
  });
  const [availableSubjects, setAvailableSubjects] = useState([]);
  const [selectedSubject, setSelectedSubject] = useState('');
  const [fetchingSubjects, setFetchingSubjects] = useState(false);
  const [showNameDialog, setShowNameDialog] = useState(false);
  const [pendingFile, setPendingFile] = useState(null);
  const [pendingFileType, setPendingFileType] = useState('');
  const [renamingFile, setRenamingFile] = useState(null);
  const [newFileName, setNewFileName] = useState('');
  const [deletingFile, setDeletingFile] = useState(null);

  useEffect(() => {
    initializeApp();
  }, []);

  const initializeApp = async () => {
    // Try to load files first (they persist even if backend is down)
    await fetchAllFiles();
    
    // Then check backend health (don't treat as critical error)
    await checkHealth();
    
    // Try to fetch models if backend is available
    if (health?.ollama_connected) {
      await fetchModels();
    }
    
    // Fetch stored data status
    await fetchStoredData();
  };

  const checkHealth = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/health`);
      setHealth(response.data);
      setError(''); // Clear any previous errors
    } catch (err) {
      setHealth({ status: 'offline', ollama_connected: false });
      // Don't set error message for health check failures
      console.warn('Backend health check failed:', err.message);
    }
  };

  const fetchModels = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/models`);
      setAvailableModels(response.data.models);
      if (response.data.models.length > 0) {
        setSelectedModel(response.data.models[0]);
      }
    } catch (err) {
      console.warn('Failed to fetch models:', err.message);
      // Don't treat this as a critical error
    }
  };

  const fetchStoredData = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/stored-data`);
      setStoredData(response.data);
    } catch (err) {
      console.warn('Failed to fetch stored data:', err.message);
      // Keep default state if backend is unavailable
    }
  };

  const fetchAllFiles = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/files`);
      setAllFiles(response.data.files);
      // Save to localStorage for persistence
      localStorage.setItem('studentMarkProcessor_files', JSON.stringify(response.data.files));
      setError(''); // Clear any previous errors when files load successfully
    } catch (err) {
      console.warn('Failed to fetch files:', err.message);
      // Keep showing existing files from localStorage even if backend is unavailable
      const savedFiles = localStorage.getItem('studentMarkProcessor_files');
      if (savedFiles) {
        try {
          setAllFiles(JSON.parse(savedFiles));
        } catch {
          // If localStorage is corrupted, use empty state
        }
      }
      // Only show error if we have no files at all
      if (!allFiles.provisional.length && !allFiles.dummy.length && !allFiles.omr.length) {
        setError('Unable to load files - backend may be offline');
      }
    }
  };

  const processFile = async (file, type) => {
    setLoading(true);
    setError('');
    setProcessedData(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      
      // Only add model parameter for provisional processing
      if (type === 'provisional') {
        formData.append('model', selectedModel);
        // Add selected course if available (not required for initial processing)
        if (selectedCourse) {
          formData.append('selected_course', selectedCourse);
        }
      } else {
        // For dummy and OMR, add custom name if provided
        if (customFileName) {
          formData.append('custom_name', customFileName);
        }
      }

      const response = await axios.post(`${API_BASE_URL}/process/${type}`, formData, {
        headers: {
          'Content-Type': 'multipart/form-data'
        }
      });

      setProcessedData(response.data);
      // Refresh stored data status and file list immediately
      await Promise.all([
        fetchStoredData(),
        fetchAllFiles()
      ]);
      
      // Clear naming dialog if it was open
      setShowNameDialog(false);
      setCustomFileName('');
      setPendingFile(null);
      setPendingFileType('');
      
      // Clear provisional specific states
      setUploadedFile(null);
      setAvailableCourses([]);
      setSelectedCourse('');
    } catch (err) {
      setError(err.response?.data?.detail || 'Processing failed');
    } finally {
      setLoading(false);
    }
  };

  const handleFileUpload = (file, type) => {
    // For all file types, show naming dialog first
    setPendingFile(file);
    setPendingFileType(type);
    setShowNameDialog(true);
  };

  const handleNamedFileProcess = async () => {
    if (pendingFile && pendingFileType) {
      try {
        // Process file with custom name for all types
        await processFileWithName(pendingFile, pendingFileType, customFileName);
      } catch (error) {
        console.error('Error processing file:', error);
        setError('Failed to process file');
      } finally {
        // Always close the dialog regardless of success or failure
        setShowNameDialog(false);
        setPendingFile(null);
        setPendingFileType('');
        setCustomFileName('');
      }
    }
  };

  const compareData = async () => {
    setLoading(true);
    setError('');

    // Check if all files are selected
    if (!selectedFiles.provisional || !selectedFiles.dummy || !selectedFiles.omr) {
      setError('Please select files for provisional, dummy, and OMR before comparing');
      setLoading(false);
      return;
    }

    try {
      const response = await axios.post(`${API_BASE_URL}/compare-data`, null, {
        params: {
          provisional_file_id: selectedFiles.provisional,
          dummy_file_id: selectedFiles.dummy,
          omr_file_id: selectedFiles.omr,
          selected_subject: selectedSubject
        }
      });
      setComparisonResults(response.data);
      setActiveTab('comparison');
    } catch (err) {
      setError(err.response?.data?.detail || 'Comparison failed');
    } finally {
      setLoading(false);
    }
  };

  const fetchSubjects = async (fileId) => {
    setFetchingSubjects(true);
    try {
      const response = await axios.get(`${API_BASE_URL}/files/provisional/${fileId}/subjects`);
      setAvailableSubjects(response.data.subjects);
      if (response.data.subjects.length > 0) {
        setSelectedSubject(response.data.subjects[0]);
      }
    } catch (err) {
      console.error('Failed to fetch subjects:', err);
      setAvailableSubjects([]);
      setSelectedSubject('');
    } finally {
      setFetchingSubjects(false);
    }
  };

  const handleFileSelection = (fileType, fileId) => {
    // Allow deselection by clicking on already selected file
    if (selectedFiles[fileType] === fileId) {
      setSelectedFiles(prev => ({ ...prev, [fileType]: '' }));
      // Clear subjects when deselecting provisional
      if (fileType === 'provisional') {
        setAvailableSubjects([]);
        setSelectedSubject('');
      }
    } else {
      setSelectedFiles(prev => ({ ...prev, [fileType]: fileId }));
      
      // If provisional file is selected, fetch its subjects
      if (fileType === 'provisional' && fileId) {
        fetchSubjects(fileId);
      }
    }
  };

  const deleteFile = async (fileType, fileId) => {
    try {
      await axios.delete(`${API_BASE_URL}/files/${fileType}/${fileId}`);
      await fetchAllFiles();
      // Clear selection if deleted file was selected
      if (selectedFiles[fileType] === fileId) {
        setSelectedFiles(prev => ({ ...prev, [fileType]: '' }));
      }
    } catch (err) {
      setError('Failed to delete file');
    }
  };

  const renameFile = async (fileType, fileId, newName) => {
    try {
      await axios.post(`${API_BASE_URL}/files/${fileType}/${fileId}/rename`, null, {
        params: { new_name: newName }
      });
      await fetchAllFiles();
      setRenamingFile(null);
      setNewFileName('');
    } catch (err) {
      setError('Failed to rename file');
    }
  };

  const clearAllData = async () => {
    if (!window.confirm('Are you sure you want to clear all stored data?')) {
      return;
    }

    try {
      await axios.post(`${API_BASE_URL}/clear-data`);
      setStoredData({ 
        provisional: false, 
        dummy: false, 
        omr: false,
        provisional_count: 0,
        dummy_count: 0,
        omr_count: 0
      });
      setProcessedData(null);
      setComparisonResults(null);
      setError('');
    } catch (err) {
      setError('Failed to clear data');
    }
  };

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    // Clear error when changing tabs
    setError('');
  };

  const processFileWithName = async (file, type, customName = '') => {
    setLoading(true);
    setError('');
    setProcessedData(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      
      // Add custom name for all file types
      if (customName) {
        formData.append('custom_name', customName);
      }
      
      // Only add model parameter for provisional processing
      if (type === 'provisional') {
        formData.append('model', selectedModel);
        // Add selected course if available
        if (selectedCourse) {
          formData.append('selected_course', selectedCourse);
        }
      }

      const response = await axios.post(`${API_BASE_URL}/process/${type}`, formData, {
        headers: {
          'Content-Type': 'multipart/form-data'
        }
      });

      setProcessedData(response.data);
      // Refresh stored data status and file list immediately
      await Promise.all([
        fetchStoredData(),
        fetchAllFiles()
      ]);
    } catch (err) {
      setError(err.response?.data?.detail || 'Processing failed');
      throw err; // Re-throw so handleNamedFileProcess can handle it
    } finally {
      setLoading(false);
    }
  };

  const loadFile = async (fileType, fileId, fileName) => {
    try {
      await axios.post(`${API_BASE_URL}/files/${fileType}/${fileId}/load`);
      await fetchStoredData();
    } catch (err) {
      setError(`Failed to load ${fileName}`);
    }
  };

  const downloadFile = async (filename) => {
    if (!filename) {
      setError('No filename provided for download');
      return;
    }
    
    try {
      const response = await axios.get(`${API_BASE_URL}/download/${filename}`, {
        responseType: 'blob'
      });
      
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Download error:', err);
      setError(`Download failed: ${err.response?.data?.detail || err.message}`);
    }
  };

  const tabs = [
    {
      id: 'provisional',
      label: 'Provisional PDF',
      icon: FileText,
      description: 'Process provisional marks PDF with direct text extraction',
      status: storedData.provisional
    },
    {
      id: 'dummy',
      label: 'Dummy/Scanned',
      icon: Image,
      description: 'Process scanned dummy mark sheets using AI vision',
      status: storedData.dummy
    },
    {
      id: 'omr',
      label: 'OMR Sheets',
      icon: Scan,
      description: 'Process OMR (Optical Mark Recognition) sheets',
      status: storedData.omr
    },
    {
      id: 'comparison',
      label: 'Compare Data',
      icon: BarChart3,
      description: 'Compare provisional and OMR marks',
      status: comparisonResults !== null
    }
  ];

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow-sm border-b">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <div className="flex justify-between items-center">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Student Marks Processor</h1>
              <p className="text-sm text-gray-600">AI-powered document processing with data comparison</p>
            </div>
            <div className="flex items-center space-x-4">
              <StatusCard 
                title="Backend Status" 
                status={health?.status === 'healthy' ? 'online' : 'offline'}
                icon={health?.status === 'healthy' ? CheckCircle : AlertCircle}
              />
              <StatusCard 
                title="Ollama Status" 
                status={health?.ollama_connected ? 'connected' : 'disconnected'}
                icon={health?.ollama_connected ? CheckCircle : AlertCircle}
              />
              <button
                onClick={initializeApp}
                disabled={loading}
                className="flex items-center px-3 py-2 text-sm font-medium text-blue-600 bg-blue-50 rounded-md hover:bg-blue-100 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                onClick={clearAllData}
                className="flex items-center px-3 py-2 text-sm font-medium text-red-600 bg-red-50 rounded-md hover:bg-red-100 transition-colors"
              >
                <Trash2 className="w-4 h-4 mr-2" />
                Clear All Data
              </button>
            </div>
          </div>

          {/* Offline Mode Indicator */}
          {health?.status !== 'healthy' && allFiles && (allFiles.provisional.length > 0 || allFiles.dummy.length > 0 || allFiles.omr.length > 0) && (
            <div className="mb-4 bg-yellow-50 border border-yellow-200 rounded-md p-4">
              <div className="flex">
                <AlertCircle className="h-5 w-5 text-yellow-400" />
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-yellow-800">Working Offline</h3>
                  <div className="mt-2 text-sm text-yellow-700">
                    <p>Backend is offline. Showing cached files. Some features may not be available.</p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* File Management */}
        <div className="mb-6 bg-white rounded-lg shadow p-6">
          <h3 className="text-lg font-medium text-gray-900 mb-2">File Management & Comparison</h3>
          <p className="text-sm text-gray-600 mb-4">
            Select one file from each category for comparison. Click on a selected file's radio button to deselect it.
          </p>
          
          {/* Files list */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {['provisional', 'dummy', 'omr'].map((fileType) => (
              <div key={fileType} className="space-y-2">
                <h4 className="font-medium text-gray-900 capitalize flex items-center">
                  {fileType === 'provisional' && <FileText className="w-4 h-4 mr-2" />}
                  {fileType === 'dummy' && <Image className="w-4 h-4 mr-2" />}
                  {fileType === 'omr' && <Scan className="w-4 h-4 mr-2" />}
                  {fileType} Files ({allFiles[fileType]?.length || 0})
                  {selectedFiles[fileType] && (
                    <span className="ml-2 text-xs text-blue-600">(Click selected to deselect)</span>
                  )}
                </h4>
                {allFiles[fileType]?.length > 0 ? (
                  <div className="space-y-2">
                    {allFiles[fileType].map((file) => (
                      <div key={file.id} className={`p-3 border rounded-lg transition-colors ${
                        selectedFiles[fileType] === file.id 
                          ? 'border-blue-500 bg-blue-50' 
                          : 'border-gray-200 hover:border-gray-300'
                      }`}>
                        <div className="flex items-center justify-between">
                          <div className="flex items-center space-x-2">
                            <div 
                              className="relative cursor-pointer"
                              onClick={() => handleFileSelection(fileType, file.id)}
                              title={selectedFiles[fileType] === file.id ? "Click to deselect" : "Click to select"}
                            >
                              <input
                                type="radio"
                                name={`selected_${fileType}`}
                                value={file.id}
                                checked={selectedFiles[fileType] === file.id}
                                onChange={() => {}} // Handled by div onClick
                                className="text-blue-600 cursor-pointer pointer-events-none"
                              />
                            </div>
                            <div>
                              <p className={`text-sm font-medium ${
                                selectedFiles[fileType] === file.id ? 'text-blue-900' : 'text-gray-900'
                              }`}>
                                {file.display_name}
                                {selectedFiles[fileType] === file.id && (
                                  <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                                    Selected
                                  </span>
                                )}
                              </p>
                              <p className="text-xs text-gray-500">
                                {file.total_records} records • {new Date(file.created_at).toLocaleDateString()}
                              </p>
                            </div>
                          </div>
                          <div className="flex space-x-1">
                            <button
                              onClick={() => {
                                setRenamingFile({ type: fileType, id: file.id, name: file.display_name });
                                setNewFileName(file.display_name);
                              }}
                              className="text-blue-600 hover:text-blue-800 text-xs px-2 py-1 border border-blue-300 rounded hover:bg-blue-50"
                            >
                              Rename
                            </button>
                            <button
                              onClick={() => downloadFile(file.download_filename)}
                              className="text-green-600 hover:text-green-800 text-xs px-2 py-1 border border-green-300 rounded hover:bg-green-50"
                            >
                              Download
                            </button>
                            <button
                              onClick={() => setDeletingFile({ type: fileType, id: file.id, name: file.display_name })}
                              className="text-red-600 hover:text-red-800 text-xs px-2 py-1 border border-red-300 rounded hover:bg-red-50"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500 italic">No {fileType} files uploaded yet</p>
                )}
              </div>
            ))}
          </div>

          {/* Subject selection for provisional */}
          {selectedFiles.provisional && (
            <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
              <h4 className="font-medium text-blue-900 mb-2">Select Course/Subject for Comparison</h4>
              {fetchingSubjects ? (
                <div className="flex items-center">
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600 mr-2"></div>
                  <span className="text-sm text-blue-700">Loading subjects...</span>
                </div>
              ) : availableSubjects.length > 0 ? (
                <>
                  <select
                    value={selectedSubject}
                    onChange={(e) => setSelectedSubject(e.target.value)}
                    className="block w-full max-w-sm rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                  >
                    <option value="">Select a course/subject...</option>
                    {availableSubjects.map((subject) => (
                      <option key={subject} value={subject}>
                        {subject}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-blue-600 mt-1">
                    This course/subject will be used for comparison with OMR data
                  </p>
                </>
              ) : (
                <p className="text-sm text-yellow-700">
                  No subjects found for this file or still loading...
                </p>
              )}
            </div>
          )}

          {/* Compare button */}
          <div className="mt-4 pt-4 border-t border-gray-200">
            <button
              onClick={compareData}
              disabled={!selectedFiles.provisional || !selectedFiles.dummy || !selectedFiles.omr || loading}
              className="w-full py-3 px-4 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors"
            >
              {loading ? 'Comparing...' : 'Compare Selected Files'}
            </button>
            {(!selectedFiles.provisional || !selectedFiles.dummy || !selectedFiles.omr) && (
              <p className="text-xs text-gray-500 mt-2 text-center">
                Please select one file from each category to enable comparison
              </p>
            )}
          </div>
        </div>

        {/* Rename Dialog */}
        {renamingFile && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 w-96">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Rename File</h3>
              <input
                type="text"
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                className="w-full border border-gray-300 rounded-md px-3 py-2 mb-4"
                placeholder="Enter new file name"
              />
              <div className="flex justify-end space-x-3">
                <button
                  onClick={() => {
                    setRenamingFile(null);
                    setNewFileName('');
                  }}
                  className="px-4 py-2 text-gray-600 border border-gray-300 rounded-md hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  onClick={() => renameFile(renamingFile.type, renamingFile.id, newFileName)}
                  disabled={!newFileName.trim()}
                  className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-300"
                >
                  Rename
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Delete Confirmation Dialog */}
        {deletingFile && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 w-96">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Confirm Delete</h3>
              <p className="text-sm text-gray-600 mb-4">
                Are you sure you want to delete "{deletingFile.name}"? This action cannot be undone.
              </p>
              <div className="flex justify-end space-x-3">
                <button
                  onClick={() => setDeletingFile(null)}
                  className="px-4 py-2 text-gray-600 border border-gray-300 rounded-md hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    deleteFile(deletingFile.type, deletingFile.id);
                    setDeletingFile(null);
                  }}
                  className="px-4 py-2 bg-red-600 text-white rounded-md hover:bg-red-700"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Model Selection - Only for Provisional */}
        {availableModels.length > 0 && activeTab === 'provisional' && (
          <div className="mb-6 bg-white rounded-lg shadow p-6">
            <h3 className="text-lg font-medium text-gray-900 mb-4">AI Model Selection</h3>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="block w-full max-w-xs rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
            >
              {availableModels.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
            <p className="mt-2 text-sm text-gray-600">
              Selected model: <span className="font-medium">{selectedModel}</span>
            </p>
          </div>
        )}

        {/* Info for Dummy/OMR */}
        {(activeTab === 'dummy' || activeTab === 'omr') && (
          <div className="mb-6 bg-blue-50 border border-blue-200 rounded-lg p-6">
            <h3 className="text-lg font-medium text-blue-900 mb-2">Typhoon-OCR Processing</h3>
            <p className="text-sm text-blue-700">
              {activeTab === 'dummy' ? 'Dummy' : 'OMR'} documents are processed using the Typhoon-OCR-3B model, 
              which specializes in optical character recognition and table extraction from scanned documents.
            </p>
            <p className="text-xs text-blue-600 mt-2">
              Make sure you have the <code>scb10x/typhoon-ocr-3b</code> model installed in Ollama.
            </p>
          </div>
        )}

        {/* Notice for Provisional processing */}
        {activeTab === 'provisional' && (
          <div className="mb-6 bg-blue-50 border border-blue-200 rounded-lg p-4">
            <div className="flex">
              <FileText className="h-5 w-5 text-blue-400" />
              <div className="ml-3">
                <h3 className="text-sm font-medium text-blue-800">Direct Text Extraction</h3>
                <div className="mt-2 text-sm text-blue-700">
                  Provisional PDFs use direct text extraction without AI processing. No Ollama connection required.
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="bg-white rounded-lg shadow mb-6">
          <div className="border-b border-gray-200">
            <nav className="-mb-px flex space-x-8" aria-label="Tabs">
              {tabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleTabChange(tab.id)}
                    className={`${
                      isActive
                        ? 'border-indigo-500 text-indigo-600'
                        : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                    } whitespace-nowrap py-4 px-6 border-b-2 font-medium text-sm flex items-center`}
                  >
                    <Icon className="w-5 h-5 mr-2" />
                    {tab.label}
                    {tab.status && (
                      <CheckCircle className="w-4 h-4 ml-2 text-green-500" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="p-6">
            {/* Tab Content */}
            {activeTab !== 'comparison' && (
              <>
                <div className="mb-4">
                  <h3 className="text-lg font-medium text-gray-900">
                    {tabs.find(t => t.id === activeTab)?.label}
                  </h3>
                  <p className="text-sm text-gray-600">
                    {tabs.find(t => t.id === activeTab)?.description}
                  </p>
                </div>

                <FileUploader
                  onFileSelect={(file) => handleFileUpload(file, activeTab)}
                  accept=".pdf"
                  loading={loading}
                />
              </>
            )}

            {/* Comparison Tab Content */}
            {activeTab === 'comparison' && (
              <div>
                <div className="mb-4">
                  <h3 className="text-lg font-medium text-gray-900">Data Comparison Results</h3>
                  <p className="text-sm text-gray-600">
                    Compare provisional marks with OMR marks via dummy number mapping
                  </p>
                </div>

                {comparisonResults ? (
                  <div>
                    <div className="mb-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <BarChart3 className="w-5 h-5 text-blue-600 mr-2" />
                          <span className="font-medium">Total Records</span>
                        </div>
                        <p className="text-2xl font-bold text-blue-600 mt-2">
                          {comparisonResults.total_records}
                        </p>
                      </div>
                      <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <CheckCircle className="w-5 h-5 text-green-600 mr-2" />
                          <span className="font-medium">Matches</span>
                        </div>
                        <p className="text-2xl font-bold text-green-600 mt-2">
                          {comparisonResults.matches}
                        </p>
                      </div>
                      <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <AlertCircle className="w-5 h-5 text-red-600 mr-2" />
                          <span className="font-medium">Mismatches</span>
                        </div>
                        <p className="text-2xl font-bold text-red-600 mt-2">
                          {comparisonResults.mismatches}
                        </p>
                      </div>
                    </div>

                    <div className="mb-4">
                      <button
                        onClick={() => downloadFile(comparisonResults.download_url.split('/').pop())}
                        className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
                      >
                        <Download className="w-4 h-4 mr-2" />
                        Download Comparison Results
                      </button>
                    </div>

                    {/* Comparison Table */}
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Register No
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Student Name
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Dummy Number
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Provisional Marks
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              OMR Marks
                            </th>
                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                              Status
                            </th>
                          </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-gray-200">
                          {comparisonResults.data.map((row, index) => (
                            <tr key={index} className={row.Marks_Match ? 'bg-green-50' : 'bg-red-50'}>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Register_No}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Student_Name}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Dummy_Number}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.Provisional_Marks || 'N/A'}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                {row.OMR_Marks || 'N/A'}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap">
                                <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                                  row.Marks_Match 
                                    ? 'bg-green-100 text-green-800' 
                                    : 'bg-red-100 text-red-800'
                                }`}>
                                  {row.Status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8">
                    <BarChart3 className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                    <p className="text-gray-500">
                      Upload provisional, dummy, and OMR documents to enable comparison
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Error Display */}
            {error && (
              <div className="mt-4 bg-red-50 border border-red-200 rounded-md p-4">
                <div className="flex">
                  <AlertCircle className="h-5 w-5 text-red-400" />
                  <div className="ml-3">
                    <h3 className="text-sm font-medium text-red-800">Error</h3>
                    <div className="mt-2 text-sm text-red-700">
                      <p>{error}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Results Display */}
            {processedData && activeTab !== 'comparison' && (
              <div className="mt-6 space-y-6">
                <div className="bg-green-50 border border-green-200 rounded-md p-4">
                  <div className="flex">
                    <CheckCircle className="h-5 w-5 text-green-400" />
                    <div className="ml-3">
                      <h3 className="text-sm font-medium text-green-800">
                        Processing Complete
                      </h3>
                      <div className="mt-2 text-sm text-green-700">
                        <p>{processedData.message}</p>
                      </div>
                    </div>
                  </div>
                </div>

                {processedData.download_url && (
                  <button
                    onClick={() => downloadFile(processedData.download_url.split('/').pop())}
                    className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
                  >
                    <Download className="w-4 h-4 mr-2" />
                    Download Excel File
                  </button>
                )}

                {processedData.data && processedData.data.length > 0 && (
                  <DataTable data={processedData.data} />
                )}
              </div>
            )}
          </div>
        </div>

        {/* File Naming Dialog */}
        {showNameDialog && (
          <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
            <div className="relative top-20 mx-auto p-5 border w-96 shadow-lg rounded-md bg-white">
              <div className="mt-3">
                <h3 className="text-lg font-medium text-gray-900 mb-4">
                  Name Your {pendingFileType?.charAt(0).toUpperCase() + pendingFileType?.slice(1)} File
                  {loading && (
                    <span className="ml-2 text-sm text-blue-600 flex items-center">
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600 mr-1"></div>
                      Processing...
                    </span>
                  )}
                </h3>
                <p className="text-sm text-gray-600 mb-3">
                  Enter a custom name for this file. This will be used as the display name and filename.
                </p>
                <input
                  type="text"
                  value={customFileName}
                  onChange={(e) => setCustomFileName(e.target.value)}
                  placeholder={`Enter a name for your ${pendingFileType} file...`}
                  disabled={loading}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 disabled:bg-gray-100"
                />
                <div className="flex justify-end space-x-3 mt-4">
                  <button
                    onClick={() => {
                      setShowNameDialog(false);
                      setPendingFile(null);
                      setPendingFileType('');
                      setCustomFileName('');
                    }}
                    disabled={loading}
                    className="px-4 py-2 bg-gray-300 text-gray-700 rounded-md hover:bg-gray-400 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => handleNamedFileProcess()}
                    disabled={!customFileName.trim() || loading}
                    className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-300"
                  >
                    {loading ? 'Processing...' : 'Process File'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
