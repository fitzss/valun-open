import pytest
from account_service import AccountService, test_duplicate_email_rejection, test_valid_account_creation

class TestAccountService:
    def test_duplicate_email_rejection(self):
        test_duplicate_email_rejection()
    
    def test_valid_account_creation(self):
        test_valid_account_creation()
    
    def test_email_normalization(self):
        service = AccountService()
        
        # Leading/trailing spaces should be trimmed
        result = service.create_account("  spaced@example.com  ", "spaceduser", "password123")
        assert result['email'] == "spaced@example.com"
        
    def test_password_validation(self):
        service = AccountService()
        
        # Short password should be rejected
        with pytest.raises(ValueError):
            service.create_account("short@example.com", "shortuser", "abc")
        
        # Valid password should succeed
        result = service.create_account("valid@example.com", "validuser", "validpassword123")
        assert result['email'] == "valid@example.com"
